import { settings, onSettingsChanged } from './settings';
import * as vscode from 'vscode';
import {
    resolveUiLanguage,
    uiLanguageLabel,
    uiText,
    uiTextFormat,
    type UiLanguage,
    type UiTextKey
} from './uiLocalization';
import {
    blocksButtonStyleLabelKeys,
    getBlocksButtonStyle,
    getReviewMode,
    reviewModeLabelKeys,
    type ReviewMode
} from './reviewMode';

type BooleanSetting = {
    kind: 'boolean';
    key: string;
    label: UiTextKey;
    defaultValue?: boolean;
    helpText?: UiTextKey;
};

type ActionSetting = {
    kind: 'action';
    id: string;
    label: UiTextKey;
    command: string;
    icon: string;
    description?: UiTextKey;
};

type SettingDefinition = BooleanSetting | ActionSetting;

type SettingGroup = {
    id: string;
    label: UiTextKey;
    icon: string;
    items: SettingDefinition[];
    /** A group holding one review mode's display options; marked while that mode is in use. */
    mode?: ReviewMode;
    /** Groups nested below this group's own items. */
    groups?: SettingGroup[];
};

type SettingsTreeItem = SettingItem | SettingGroupItem | SettingActionItem;

class SettingItem extends vscode.TreeItem {
    constructor(
        public readonly settingKey: string,
        label: string,
        public readonly isEnabled: boolean,
        helpText: string | undefined,
        language: UiLanguage
    ) {
        super(label, vscode.TreeItemCollapsibleState.None);
        this.iconPath = new vscode.ThemeIcon(isEnabled ? 'check' : 'circle-large-outline');
        this.description = uiText(isEnabled ? 'on' : 'off', language);
        this.contextValue = 'settingItem';
        this.command = {
            command: 'secondGlance.toggleSetting',
            title: label,
            arguments: [settingKey]
        };
        const action = uiText(isEnabled ? 'clickDisable' : 'clickEnable', language);
        this.tooltip = helpText ? `${helpText}\n\n${action}` : action;
    }
}

class SettingGroupItem extends vscode.TreeItem {
    constructor(public readonly groupId: string, label: string, iconId: string, description?: string) {
        super(label, vscode.TreeItemCollapsibleState.Collapsed);
        this.iconPath = new vscode.ThemeIcon(iconId);
        this.contextValue = 'settingGroup';
        this.description = description;
    }
}

class SettingActionItem extends vscode.TreeItem {
    constructor(
        public readonly actionId: string,
        label: string,
        command: vscode.Command,
        iconId: string,
        description?: string
    ) {
        super(label, vscode.TreeItemCollapsibleState.None);
        this.iconPath = new vscode.ThemeIcon(iconId);
        this.command = command;
        this.contextValue = 'settingAction';
        this.description = description;
    }
}

/** Display options of each review mode, nested in the review mode group. */
const MODE_DISPLAY_GROUPS: SettingGroup[] = [
    {
        id: 'gitDiffDisplay',
        label: 'gitDiffDisplay',
        icon: 'diff',
        mode: 'gitDiff',
        items: [
            { kind: 'boolean', key: 'openPendingFilesAsDiff', label: 'openPendingFilesAsDiff', helpText: 'helpOpenPendingFilesAsDiff' },
            { kind: 'boolean', key: 'gitDiffCodeLens', label: 'gitDiffCodeLens', defaultValue: false, helpText: 'helpGitDiffCodeLens' },
            { kind: 'boolean', key: 'showDeletedLinesBadge', label: 'deletedBadge' }
        ]
    },
    {
        id: 'blocksDisplay',
        label: 'blocksDisplay',
        icon: 'layout-panel',
        mode: 'blocks',
        items: [
            { kind: 'action', id: 'blocksButtonStyle', label: 'blocksButtonStyle', command: 'secondGlance.selectBlocksButtonStyle', icon: 'layout' },
            { kind: 'action', id: 'configureInlineReview', label: 'configureInlineReview', command: 'secondGlance.configureProposedApi', icon: 'beaker', description: 'configureInlineReviewDescription' }
        ]
    },
    {
        id: 'trackChangesDisplay',
        label: 'trackChangesDisplay',
        icon: 'edit',
        mode: 'trackChanges',
        items: [
            { kind: 'boolean', key: 'highlightAddedLines', label: 'addedLines' },
            { kind: 'boolean', key: 'highlightModifiedLines', label: 'modifiedLines' },
            { kind: 'boolean', key: 'highlightWordChanges', label: 'wordChanges' },
            { kind: 'boolean', key: 'showRemovedTextInline', label: 'removedTextInline' },
            { kind: 'boolean', key: 'showDeletedLinesBadge', label: 'deletedBadge' }
        ]
    },
];

const SETTINGS: SettingGroup[] = [
    {
        id: 'general',
        label: 'general',
        icon: 'globe',
        items: [
            { kind: 'action', id: 'language', label: 'language', command: 'secondGlance.selectUiLanguage', icon: 'language' },
            { kind: 'boolean', key: 'showHover', label: 'showHover', defaultValue: false },
            { kind: 'boolean', key: 'commentButton', label: 'commentButton' }
        ]
    },
    {
        // Choosing the mode first, then each mode's display options; the group shows the mode in use.
        id: 'reviewMode',
        label: 'reviewMode',
        icon: 'eye',
        items: [
            { kind: 'action', id: 'reviewMode', label: 'chooseReviewMode', command: 'secondGlance.selectReviewMode', icon: 'eye' }
        ],
        groups: MODE_DISPLAY_GROUPS
    },
    {
        id: 'trackingScope',
        label: 'trackingScope',
        icon: 'filter',
        items: [
            { kind: 'action', id: 'trackInclude', label: 'editTrackIncludes', command: 'secondGlance.editTrackIncludes', icon: 'list-filter', description: 'includeDescription' },
            { kind: 'action', id: 'watchExclude', label: 'editCustomIgnores', command: 'secondGlance.editWatchExcludes', icon: 'exclude', description: 'ignoreDescription' },
            { kind: 'boolean', key: 'skipKnownBinaryFiles', label: 'skipBinary' },
            { kind: 'action', id: 'projectGitignore', label: 'gitignore', command: 'secondGlance.editWatchExcludes', icon: 'git-branch', description: 'helpGitignore' },
            { kind: 'boolean', key: 'useBuiltInExcludes', label: 'builtInIgnores' },
            { kind: 'boolean', key: 'useUnityExcludes', label: 'unityIgnores' },
            { kind: 'boolean', key: 'useLatexExcludes', label: 'latexIgnores' },
            { kind: 'boolean', key: 'useVSCodeFilesExcludes', label: 'filesExclude', helpText: 'helpFilesExclude' },
            { kind: 'boolean', key: 'useVSCodeSearchExcludes', label: 'searchExclude', defaultValue: false },
            { kind: 'boolean', key: 'useVSCodeWatcherExcludes', label: 'watcherExclude', defaultValue: false, helpText: 'helpWatcherExclude' }
        ]
    },
    {
        id: 'changeDetection',
        label: 'changeDetection',
        icon: 'pulse',
        items: [
            { kind: 'boolean', key: 'autoStartRecording', label: 'autoStartRecording', helpText: 'helpAutoStartRecording' }
        ]
    },
    {
        id: 'reviewSafety',
        label: 'reviewSafety',
        icon: 'shield',
        items: [
            { kind: 'boolean', key: 'confirmReversions', label: 'confirmReversions' },
            { kind: 'boolean', key: 'confirmFileAccepts', label: 'confirmFileAccepts' },
            { kind: 'boolean', key: 'confirmFolderReversions', label: 'confirmFolderReversions' },
            { kind: 'boolean', key: 'confirmFolderAccepts', label: 'confirmFolderAccepts' },
            { kind: 'boolean', key: 'confirmBaselineResets', label: 'confirmBaselineResets' }
        ]
    },
    {
        id: 'pendingList',
        label: 'pendingList',
        icon: 'list-tree',
        items: [
            { kind: 'action', id: 'sortOrder', label: 'fileOrder', command: 'secondGlance.selectSortOrder', icon: 'sort-precedence' },
            { kind: 'boolean', key: 'showFullFilePaths', label: 'fullPaths', defaultValue: false },
            { kind: 'boolean', key: 'showFolders', label: 'folders', defaultValue: false },
            { kind: 'boolean', key: 'showFlatViewSubdirectories', label: 'flatPaths' }
        ]
    },
    {
        id: 'moreDisplay',
        label: 'moreDisplay',
        icon: 'preview',
        items: [
            { kind: 'action', id: 'defaultOpenMode', label: 'defaultOpenMode', command: 'secondGlance.selectDefaultOpenMode', icon: 'preview' },
            { kind: 'boolean', key: 'openWebviewBeside', label: 'besideView', defaultValue: false },
            { kind: 'boolean', key: 'webviewDefaultSplit', label: 'webviewSplit' }
        ]
    },
    {
        id: 'historyAndCheckpoints',
        label: 'historyAndCheckpoints',
        icon: 'history',
        items: [
            { kind: 'boolean', key: 'checkpoints.enabled', label: 'workspaceCheckpoints', defaultValue: false, helpText: 'helpWorkspaceCheckpoints' }
        ]
    },
    {
        id: 'tools',
        label: 'tools',
        icon: 'tools',
        items: [
            { kind: 'action', id: 'search', label: 'searchSettings', command: 'secondGlance.searchSettings', icon: 'search' },
            { kind: 'action', id: 'rescan', label: 'rescanPending', command: 'secondGlance.rescanPendingScope', icon: 'refresh', description: 'rescanDescription' },
            { kind: 'action', id: 'nativeSettings', label: 'openNativeSettings', command: 'secondGlance.openNativeSettings', icon: 'settings-gear', description: 'nativeSettingsDescription' }
        ]
    }
];

const ALL_SETTING_GROUPS: SettingGroup[] = [...SETTINGS, ...MODE_DISPLAY_GROUPS];

export class SettingsTreeDataProvider implements vscode.TreeDataProvider<SettingsTreeItem> {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<SettingsTreeItem | undefined>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
    private readonly configurationChangeDisposable: vscode.Disposable;
    private readonly registeredSettingKeys: Set<string>;

    constructor(extensionPackageJSON?: any) {
        this.registeredSettingKeys = this.getRegisteredSettingKeys(extensionPackageJSON);
        this.configurationChangeDisposable = onSettingsChanged(event => {
            if (event.affectsConfiguration('secondGlance')) {
                this.refresh();
            }
        });
    }

    public refresh(): void {
        this._onDidChangeTreeData.fire(undefined);
    }

    getTreeItem(element: SettingsTreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: SettingGroupItem): SettingsTreeItem[] {
        const language = resolveUiLanguage();
        const mode = getReviewMode();
        if (!element) {
            return SETTINGS.map(group => new SettingGroupItem(
                group.id,
                uiText(group.label, language),
                group.icon,
                group.id === 'reviewMode' ? uiText(reviewModeLabelKeys[mode], language) : undefined
            ));
        }

        const group = ALL_SETTING_GROUPS.find(candidate => candidate.id === element.groupId);
        if (!group) {
            return [];
        }
        return [
            ...group.items.flatMap(setting => this.createTreeItem(setting, language)),
            ...(group.groups ?? []).map(child => new SettingGroupItem(
                child.id,
                uiText(child.label, language),
                child.icon,
                child.mode === mode ? uiText('inUse', language) : undefined
            ))
        ];
    }

    public async toggleSetting(settingKey: string): Promise<void> {
        if (!this.isRegisteredSetting(settingKey)) {
            void vscode.window.showWarningMessage(
                uiTextFormat('settingUnavailable', { key: `secondGlance.${settingKey}` })
            );
            return;
        }

        const definition = ALL_SETTING_GROUPS.flatMap(group => group.items)
            .find((item): item is BooleanSetting => item.kind === 'boolean' && item.key === settingKey);
        const config = settings();
        const currentValue = config.get<boolean>(settingKey, definition?.defaultValue ?? true);
        await config.update(settingKey, !currentValue, vscode.ConfigurationTarget.Global);
        this.refresh();
    }

    public async searchSettings(): Promise<void> {
        const language = resolveUiLanguage();
        const config = settings();
        const entries = ALL_SETTING_GROUPS.flatMap(group => group.items.flatMap(setting => {
            if (setting.kind === 'boolean' && !this.isRegisteredSetting(setting.key)) {
                return [];
            }
            const isBoolean = setting.kind === 'boolean';
            const currentValue = isBoolean
                ? config.get<boolean>(setting.key, setting.defaultValue ?? true)
                : undefined;
            return [{
                label: uiText(setting.label, language),
                description: `${uiText(group.label, language)}${isBoolean ? ` · ${uiText(currentValue ? 'on' : 'off', language)}` : ''}`,
                detail: setting.kind === 'action'
                    ? (setting.description ? uiText(setting.description, language) : undefined)
                    : (setting.helpText ? uiText(setting.helpText, language) : undefined),
                setting
            }];
        }));

        const selected = await vscode.window.showQuickPick(entries, {
            placeHolder: uiText('searchPlaceholder', language),
            matchOnDescription: true,
            matchOnDetail: true
        });
        if (!selected) {
            return;
        }
        if (selected.setting.kind === 'boolean') {
            await vscode.commands.executeCommand('secondGlance.toggleSetting', selected.setting.key);
        } else if (selected.setting.command !== 'secondGlance.searchSettings') {
            await vscode.commands.executeCommand(selected.setting.command);
        }
    }

    private createTreeItem(setting: SettingDefinition, language: UiLanguage): SettingsTreeItem[] {
        if (setting.kind === 'boolean') {
            if (!this.isRegisteredSetting(setting.key)) {
                return [];
            }
            const value = settings()
                .get<boolean>(setting.key, setting.defaultValue ?? true);
            return [new SettingItem(
                setting.key,
                uiText(setting.label, language),
                value,
                setting.helpText ? uiText(setting.helpText, language) : undefined,
                language
            )];
        }

        let description = setting.description ? uiText(setting.description, language) : undefined;
        let label = uiText(setting.label, language);
        const config = settings();
        if (setting.id === 'reviewMode') {
            description = uiText(reviewModeLabelKeys[getReviewMode()], language);
        } else if (setting.id === 'blocksButtonStyle') {
            description = uiText(blocksButtonStyleLabelKeys[getBlocksButtonStyle()], language);
        } else if (setting.id === 'language') {
            description = uiLanguageLabel(config.get('uiLanguage', 'auto'), language);
        } else if (setting.id === 'defaultOpenMode') {
            description = this.openModeLabel(config.get('defaultOpenMode', 'auto'));
        } else if (setting.id === 'sortOrder') {
            description = config.get<string>('sortOrder', 'time') === 'name' ? 'Name' : 'Latest Change';
        }
        return [new SettingActionItem(
            setting.id,
            label,
            { command: setting.command, title: label },
            setting.icon,
            description
        )];
    }

    private openModeLabel(mode: string): string {
        const labels: Record<string, string> = {
            auto: uiText('openModeAuto'),
            webview: 'Webview',
            inline: 'Review Projection',
            nativeInline: 'Native Inline',
            sideBySide: 'Side-by-Side',
            original: 'Original',
            splitOriginalWebview: 'Original | Webview'
        };
        return labels[mode] ?? 'Webview';
    }

    private isRegisteredSetting(settingKey: string): boolean {
        return this.registeredSettingKeys.size === 0 || this.registeredSettingKeys.has(`secondGlance.${settingKey}`);
    }

    private getRegisteredSettingKeys(extensionPackageJSON?: any): Set<string> {
        const keys = new Set<string>();
        const configuration = extensionPackageJSON?.contributes?.configuration;
        for (const config of (Array.isArray(configuration) ? configuration : [configuration])) {
            const properties = config?.properties;
            if (properties && typeof properties === 'object') {
                Object.keys(properties).forEach(key => keys.add(key));
            }
        }
        return keys;
    }

    public dispose(): void {
        this.configurationChangeDisposable.dispose();
        this._onDidChangeTreeData.dispose();
    }
}
