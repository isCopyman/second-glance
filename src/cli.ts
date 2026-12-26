import * as fs from 'fs';
import { runScope } from './scopeCommand';
import { readRules } from './projectScope';
import { ProjectRules } from '../packages/core';
import * as path from 'path';
import { addComment, agentName, listComments, replyToComment, resolveComment } from './commentCommand';
import { CommentStore } from './commentStore';
import { parseSince, runHistory, runShow } from './historyCommand';
import { buildHunks, formatUnifiedDiff, formatWordDiff, reviewLines } from './pendingReport';
import {
    computePending,
    defaultWorkspaceStorage,
    isWithin,
    listReviewStores,
    readStoredBaseline,
    selectReviewStore
} from './pendingStore';

const USAGE = `Usage: second-glance <command> [options] [paths...]

Second Glance Pending: what changed since the last review (Keep or Reject), by anyone, compared
with the saved files on disk, the history of saves, comments and project rules.
Scope and comment commands write private data only. Paths default to the whole review root.

Commands:
  scope [--json]             Project rules, Pending counts and saves over seven days.
  scope why <file>           Explain which rule applies.
  scope ignore|track|only <pattern...> [--reason <text>] [--as <name>]
  scope remove <pattern>     Remove a project rule. Use gitignore to reset Git handling.
  scope gitignore on|off     Follow or bypass Git ignore rules for this project.
  status [paths...]          List files with Pending changes and their line counts.
  diff [paths...]            Unified diff of the Pending changes against the review baseline.
  diff --words [paths...]    Only the changed text, marked [-removed-] and {+added+}.
  history [paths...]         Every save VS Code observed (yours, agents', tools'), newest
                             first, one line each with an id, like git log.
  history -p [paths...]      The same with each save's change.
  history --net [paths...]   Each file's combined change over the window, like git diff A B.
  show <id>...               One save and its change, like git show.
  comments [paths...]        Open comments with the text they are about and what is around it.
  comment <file> -m <text>   Comment on --quote <text> or --line <n>; shows up in VS Code.
  reply <id> -m <text>       Reply to a comment.
  resolve <id>               Mark a comment as resolved.

Options:
  -U, --context <n>   Context lines (default 3; 0 with --words and for prose in history).
  --since <when>      history window start: 45m, 6h, 2d, 13:00, or a date (default 24h).
  --until <when>      history window end (default now).
  -n <count>          history: list at most this many saves (default 50).
  --max-lines <n>     history: lines shown per change (default 60).
  -m, --message <s>   Comment or reply text in Markdown; - reads it from standard input.
  --quote <text>      comment: the exact text to comment on.
  --line <n>          comment: the line to comment on, or which match of --quote.
  --as <name>         scope, comment, reply, resolve: your name, such as codex (default agent).
  --reason <text>     Explain why a project rule was added.
  --all               comments: include resolved ones.
  --json              Print scope, status, history, show or comments as JSON.
  --storage <dir>     VS Code workspaceStorage directory.
  -h, --help          Show this help.`;

interface Options {
    command: string;
    paths: string[];
    words: boolean;
    json: boolean;
    context?: number;
    storage?: string;
    since?: string;
    until?: string;
    limit?: number;
    patch: boolean;
    net: boolean;
    maxLines?: number;
    message?: string;
    quote?: string;
    line?: number;
    author?: string;
    reason?: string;
    all: boolean;
}

class UsageError extends Error {}

function textValue(option: string, value: string | undefined): string {
    if (!value) {
        throw new UsageError(`${option} needs text`);
    }
    return value;
}

const COMMENT_COMMANDS = ['comments', 'comment', 'reply', 'resolve'];

function runComments(options: Options, cwd: string, write: (text: string) => void, warn: (text: string) => void): number {
    const store = new CommentStore();
    const [first] = options.paths;
    if (options.command === 'comments') {
        const targets = options.paths.map(target => path.resolve(cwd, target));
        const storage = options.storage ?? process.env.SECOND_GLANCE_WORKSPACE_STORAGE ?? defaultWorkspaceStorage();
        const root = selectReviewStore(listReviewStores(storage), targets[0] ?? cwd)?.root ?? cwd;
        return listComments(store, { root, targets, all: options.all, json: options.json, write, warn });
    }
    const author = agentName(options.author);
    if (!first || options.paths.length > 1 || !author) {
        warn(!author ? 'The name "user" is for comments written in VS Code; sign with your own name.'
            : `${options.command} needs one ${options.command === 'comment' ? 'file' : 'comment id'}.`);
        return 2;
    }
    if (options.command === 'resolve') {
        return resolveComment(store, { id: first, author, write, warn });
    }
    const body = (options.message === '-' ? fs.readFileSync(0, 'utf8') : options.message ?? '').trim();
    if (!body) {
        warn(`${options.command} needs -m <text>.`);
        return 2;
    }
    if (options.command === 'reply') {
        return replyToComment(store, { id: first, body, author, write, warn });
    }
    if (options.quote === undefined && options.line === undefined) {
        warn('comment needs --quote <text> or --line <n>.');
        return 2;
    }
    return addComment(store, {
        file: path.resolve(cwd, first), quote: options.quote, line: options.line, body, author, write, warn
    });
}

function parseArguments(args: string[]): Options {
    const options: Options = { command: '', paths: [], words: false, json: false, patch: false, net: false, all: false };
    for (let index = 0; index < args.length; index++) {
        const argument = args[index];
        if (argument === '--words') {
            options.words = true;
        } else if (argument === '--json') {
            options.json = true;
        } else if (argument === '-p' || argument === '--patch') {
            options.patch = true;
        } else if (argument === '--net') {
            options.net = true;
        } else if (argument === '--all') {
            options.all = true;
        } else if (argument === '-m' || argument === '--message') {
            options.message = textValue(argument, args[++index]);
        } else if (argument === '--quote') {
            options.quote = textValue(argument, args[++index]);
        } else if (argument === '--as') {
            options.author = textValue(argument, args[++index]);
        } else if (argument === '--reason') {
            options.reason = textValue(argument, args[++index]);
        } else if (argument === '--line') {
            options.line = Number(args[++index]);
            if (!Number.isInteger(options.line) || options.line < 1) {
                throw new UsageError('--line needs a positive whole number');
            }
        } else if (argument === '-n') {
            options.limit = Number(args[++index]);
            if (!Number.isInteger(options.limit) || options.limit < 1) {
                throw new UsageError('-n needs a positive whole number');
            }
        } else if (argument === '--until') {
            options.until = args[++index];
            if (!options.until) {
                throw new UsageError('--until needs a time');
            }
        } else if (argument === '-U' || argument === '--context') {
            options.context = Number(args[++index]);
            if (!Number.isInteger(options.context) || options.context < 0) {
                throw new UsageError(`${argument} needs a whole number`);
            }
        } else if (argument === '--since') {
            options.since = args[++index];
            if (!options.since) {
                throw new UsageError('--since needs a time');
            }
        } else if (argument === '--max-lines') {
            options.maxLines = Number(args[++index]);
            if (!Number.isInteger(options.maxLines) || options.maxLines < 1) {
                throw new UsageError('--max-lines needs a positive whole number');
            }
        } else if (argument === '--storage') {
            options.storage = args[++index];
            if (!options.storage) {
                throw new UsageError('--storage needs a directory');
            }
        } else if (argument.startsWith('-')) {
            throw new UsageError(`Unknown option ${argument}`);
        } else if (!options.command) {
            options.command = argument;
        } else {
            options.paths.push(argument);
        }
    }
    return options;
}

function toPosix(value: string): string {
    return value.split(path.sep).join('/');
}

export function run(args: string[], cwd: string, write: (text: string) => void, warn: (text: string) => void): number {
    if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
        write(USAGE);
        return args.length === 0 ? 2 : 0;
    }
    let options: Options;
    try {
        options = parseArguments(args);
    } catch (error) {
        warn(`${(error as Error).message}\n\n${USAGE}`);
        return 2;
    }
    if (COMMENT_COMMANDS.includes(options.command)) {
        return runComments(options, cwd, write, warn);
    }
    if (options.command === 'scope') {
        const storage = options.storage ?? process.env.SECOND_GLANCE_WORKSPACE_STORAGE ?? defaultWorkspaceStorage();
        const selected = selectReviewStore(listReviewStores(storage), cwd);
        try {
            return runScope(selected?.root ?? cwd, selected?.store, cwd, options, write);
        } catch (error) {
            warn((error as Error).message);
            return 2;
        }
    }
    if (!['status', 'diff', 'history', 'show'].includes(options.command)) {
        warn(`Unknown command ${options.command}\n\n${USAGE}`);
        return 2;
    }

    if (options.command === 'show' && options.paths.length === 0) {
        warn(`show needs a save id from second-glance history\n\n${USAGE}`);
        return 2;
    }
    // show takes save ids, not paths.
    const targets = options.command === 'show' ? [] : options.paths.map(target => path.resolve(cwd, target));
    const storage = options.storage ?? process.env.SECOND_GLANCE_WORKSPACE_STORAGE ?? defaultWorkspaceStorage();
    const selected = selectReviewStore(listReviewStores(storage), targets[0] ?? cwd);
    if (!selected) {
        warn(`No Second Glance review baseline covers ${targets[0] ?? cwd}.\n` +
            'Open the folder in VS Code with Second Glance recording, then try again.');
        return 2;
    }
    const scope = {
        storeDirectory: selected.store.directory,
        root: selected.root,
        targets,
        excluded: selected.store.excluded ?? []
    };
    if (options.command === 'show') {
        return runShow({ ...scope, ids: options.paths, json: options.json, context: options.context, write, warn });
    }
    if (options.command === 'history') {
        const now = new Date();
        const since = options.since ? parseSince(options.since, now) : new Date(now.getTime() - 86_400_000);
        const until = options.until ? parseSince(options.until, now) : undefined;
        if (!since || (options.until && !until)) {
            warn(`Cannot read ${!since ? `--since ${options.since}` : `--until ${options.until}`}; use 45m, 6h, 2d, 13:00 or a date.`);
            return 2;
        }
        return runHistory({
            ...scope,
            since,
            until,
            json: options.json,
            patch: options.patch,
            net: options.net,
            limit: options.limit ?? 50,
            context: options.context,
            maxLines: options.maxLines ?? 60,
            write
        });
    }
    const baseline = readStoredBaseline(selected.store.directory);
    if (!baseline) {
        warn(`The review baseline in ${selected.store.directory} could not be read or failed verification.`);
        return 2;
    }
    if (baseline.unreadable.length > 0) {
        warn(`Skipped ${baseline.unreadable.length} file(s) whose baseline snapshot is unreadable.`);
    }
    if (!selected.store.excluded) {
        warn('This baseline has no exclusion list yet, so excluded files may be listed. ' +
            'Opening the folder in VS Code writes it.');
    }

    const root = selected.root;
    const project = new ProjectRules(readRules(root));
    const pending = computePending(
        baseline,
        selected.store.excluded ?? [],
        filePath => isWithin(root, filePath) &&
            (!targets.length || targets.some(target => isWithin(target, filePath))) &&
            project.decide(toPosix(path.relative(root, filePath)))?.tracked !== false
    );
    const context = options.context ?? (options.words ? 0 : 3);
    const files = pending.map(file => {
        const hunks = buildHunks(reviewLines(file.baseline), reviewLines(file.current), context);
        const lines = hunks.flatMap(hunk => hunk.lines);
        return {
            ...file,
            relativePath: toPosix(path.relative(root, file.filePath)),
            hunks,
            added: lines.filter(line => line.kind === '+').length,
            removed: lines.filter(line => line.kind === '-').length
        };
    });

    if (options.command === 'status') {
        if (options.json) {
            write(JSON.stringify({
                root,
                recording: baseline.isRecording,
                files: files.map(({ relativePath, status, added, removed }) => ({ path: relativePath, status, added, removed }))
            }, null, 2));
            return 0;
        }
        const state = baseline.isRecording ? '' : ' (recording paused)';
        if (files.length === 0) {
            write(`No Pending changes under ${root}${state}.`);
            return 0;
        }
        const width = Math.max(...files.map(file => file.relativePath.length));
        write([
            `Pending under ${root}${state}: ${files.length} file(s)`,
            ...files.map(file =>
                `${file.status[0].toUpperCase()}  ${file.relativePath.padEnd(width)}  +${file.added} -${file.removed}`
            )
        ].join('\n'));
        return 0;
    }

    const format = options.words ? formatWordDiff : formatUnifiedDiff;
    write(files.map(file => format(file.relativePath, file.status, file.hunks)).join('\n'));
    return 0;
}

if (require.main === module) {
    process.exitCode = run(
        process.argv.slice(2),
        process.cwd(),
        text => process.stdout.write(text.endsWith('\n') || text.length === 0 ? text : `${text}\n`),
        text => process.stderr.write(`${text}\n`)
    );
}
