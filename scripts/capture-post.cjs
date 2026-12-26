// Windows, Node 22, installed Code + Chinese pack. npm ci && npm run compile
// node scripts/capture-post.cjs <output directory> <Code.exe>
// One isolated Extension Test Host. No settings or installations in the normal profile.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const scene = require('./post-scenes.cjs');
const project = path.resolve(__dirname,'..');
const write = (p, text) => fs.writeFileSync(p, text);
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true}).trim();
const save = (root, name, text) => write(path.join(root,name),text);
function commit(root, names, title) {
    git(root,'add','--',...names);
    git(root,'-c','user.name=借阅助手','-c','user.email=agent@example.invalid','commit','-m',title);
}
async function wait(fn, description) {
    for(let i=0;i<100;i++){
        const result = await fn();
        if(result) return result;
        await sleep(120);
    }
    throw new Error('Timeout: '+description);
}
async function launch(){
    const output=path.resolve(process.argv[2]);
    fs.mkdirSync(output,{recursive:true});
    const cache=path.join(project,'.vscode-test-ui');
    fs.mkdirSync(cache,{recursive:true});
    const run=fs.mkdtempSync(path.join(cache,'post-'));
    // The unfiltered CLI prints its absolute root. Use a temporary drive for the
    // synthetic folder so the output cannot expose the checkout path.
    const drive=[...'TUVWXYZ'].map(x=>x+':').find(x=>!fs.existsSync(x+path.sep));
    assert.ok(drive);
    const subst=(...args)=>execFileSync('subst',args,{windowsHide:true,encoding:'utf8'});
    subst(drive,run);
    try{
        await capture(run,output,drive+path.sep);
    }finally{
        if(subst().split(/\r?\n/).some(line=>line.startsWith(drive) && line.endsWith(run)))
            subst(drive,'/d');
    }
}

async function capture(run,output,mount){
    const root=path.join(mount,'邻里图书角'), profile=path.join(run,'profile');
    fs.mkdirSync(root);
    fs.mkdirSync(path.join(profile,'User'),{recursive:true});
    const packs=JSON.parse(fs.readFileSync(path.join(process.env.APPDATA,'Code','languagepacks.json'),'utf8'));
    const lang=packs['zh-cn'];
    const pack=path.dirname(path.dirname(lang.translations.vscode));
    fs.cpSync(pack,path.join(run,'extensions',path.basename(pack)),{recursive:true});
    write(path.join(profile,'languagepacks.json'),JSON.stringify({'zh-cn':lang}));
    write(path.join(profile,'User','settings.json'),JSON.stringify({
        'workbench.colorTheme':'Default Light Modern','workbench.startupEditor':'none',
        'workbench.activityBar.location':'hidden','workbench.statusBar.visible':false,
        'workbench.secondarySideBar.defaultVisibility':'hidden','workbench.tips.enabled':false,
        'window.commandCenter':false,'window.menuBarVisibility':'hidden','chat.disableAIFeatures':true,
        'editor.fontSize':20,'editor.lineHeight':32,'editor.wordWrap':'on','editor.minimap.enabled':false,
        'editor.scrollBeyondLastLine':false,'diffEditor.renderOverviewRuler':false,
        'editor.renderLineHighlight':'none','editor.stickyScroll.enabled':false,'breadcrumbs.enabled':false,
        'editor.unicodeHighlight.nonBasicASCII':false,'editor.unicodeHighlight.ambiguousCharacters':false,
        'editor.guides.indentation':false,'editor.codeLensFontSize':15,'editor.lightbulb.enabled':'off',
        'diffEditor.renderSideBySide':false,'diffEditor.wordWrap':'on','diffEditor.ignoreTrimWhitespace':false,
        'diffEditor.renderMarginRevertIcon':false,'diffEditor.hideUnchangedRegions.enabled':false,
        'scm.showInputActionButton':false,'git.openRepositoryInParentFolders':'never',
        'git.autofetch':false,'git.showProgress':false,'git.decorations.enabled':false,
        'terminal.integrated.fontSize':22,'terminal.integrated.lineHeight':1.2,'terminal.integrated.letterSpacing':-1,
        'terminal.integrated.shellIntegration.enabled':false,'terminal.integrated.gpuAcceleration':'off',
        'secondGlance.uiLanguage':'zh-CN','secondGlance.confirmFileAccepts':false,
        'secondGlance.confirmFolderAccepts':false,'git.showActionButton':{publish:false,sync:false},
        'editor.fontFamily':"Consolas, 'Microsoft YaHei UI', monospace",
        'secondGlance.reviewMode':'gitDiff','telemetry.telemetryLevel':'off','update.mode':'none'
    }));
    process.env.GIT_CONFIG_GLOBAL=path.join(run,'gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM='1';
    git(root,'init','-b','main');
    for(const [name, text] of Object.entries(scene.base)) save(root,name,text);
    commit(root,Object.keys(scene.base),'登记首批馆藏和借阅规则');
    await require('@vscode/test-electron').runTests({
        vscodeExecutablePath:path.resolve(process.argv[3]),
        extensionDevelopmentPath:project, extensionTestsPath:__filename,
        extensionTestsEnv:{POST_RUN:run, POST_OUT:output,POST_ROOT:root,SECOND_GLANCE_COMMENTS:path.join(run,'comments')},
        launchArgs:[root,'--disable-workspace-trust','--skip-welcome','--skip-release-notes',
            '--locale=zh-cn','--enable-proposed-api=highbro.second-glance','--remote-debugging-port=0',
            '--user-data-dir='+profile,'--extensions-dir='+path.join(run,'extensions')]
    });
}
if(require.main===module) launch().catch(e=>{console.error(e);process.exitCode=1;});

// Use the test profile's own DevTools socket. Capture native pixels, no image edits.
async function camera(cmd){
    const port=parseInt(fs.readFileSync(path.join(process.env.POST_RUN,'profile','DevToolsActivePort'),'utf8'));
    const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    const page=targets.find(t=>t.type==='page' && t.url.includes('workbench'));
    const socket=new (require('ws'))(page.webSocketDebuggerUrl);
    await new Promise(resolve=>socket.once('open',resolve));
    let seq=0;
    const call=(method,params={})=>new Promise((resolve,reject)=>{
        const id=++seq;
        function receive(raw){
            const msg=JSON.parse(raw);
            if(msg.id!==id)return;
            socket.off('message',receive);
            if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);
        }
        socket.on('message',receive);
        socket.send(JSON.stringify({method,params,id}));
    });
    const read=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result.value;
    const bounds=async selector=>read('document.querySelector('+JSON.stringify(selector)+')?.getBoundingClientRect().toJSON()');
    async function size(width,height=900){
        await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:3,mobile:false});
        await sleep(480);
    }
    async function snap(name,selector='.part.editor',height,width){
        await cmd('notifications.clearAll');
        await sleep(550);
        const r=await bounds(selector);
        console.log(name,r.x,r.y,r.width,r.height,await read('devicePixelRatio'));
        const clip={x:r.x,y:r.y,width:width??r.width,height:height??r.height,scale:1};
        const {data}=await call('Page.captureScreenshot',{format:'png',clip});
        write(path.join(process.env.POST_OUT,name+'.png'),Buffer.from(data,'base64'));
    }
    async function enter(){
        for(const type of ['keyDown','keyUp'])
            await call('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    }
    return {size,snap,enter,read,bounds,call,close:()=>socket.close()};
}

exports.run=async()=>{
    const v=require('vscode'), cmd=v.commands.executeCommand;
    const root=v.workspace.workspaceFolders[0].uri.fsPath;
    assert.equal(path.relative(process.env.POST_ROOT,root),'');
    const api=await v.extensions.getExtension('highbro.second-glance').activate();
    await wait(()=>api.getBaselineState()==='ready','baseline');
    const gitApi=(await v.extensions.getExtension('vscode.git').activate()).getAPI(1);
    const repo=await wait(()=>gitApi.repositories[0],'git');
    const pending=async()=> (await api.getTrackedChangesAfterFlush()).map(
        ({fileName,originalContent,currentContent})=>[fileName,originalContent,currentContent]).sort();
    for(const [name, [,text]] of Object.entries(scene.files).reverse()){
        save(root,name,text);
        await wait(async()=>(await pending()).some(([file])=>file===name),name);
    }
    const before=await pending();
    await repo.status();
    console.log('BEFORE',v.env.language,before.map(a=>a[0]),repo.state.workingTreeChanges.length);
    assert.equal(before.length,7);
    assert.ok(git(root,'status','--porcelain'));
    commit(root,Object.keys(scene.files),'调整续借上限，补上到书提醒');
    await repo.status();
    await sleep(900);
    assert.equal(git(root,'status','--porcelain'),'');
    assert.equal(repo.state.workingTreeChanges.length+repo.state.indexChanges.length,0);
    assert.deepEqual(await pending(),before);
    console.log('AFTER',git(root,'rev-parse','--short','HEAD'),'Git 0, Pending 7 unchanged');
    const photo=await camera(cmd);
    const {size,snap}=photo;
    await size(700,958);
    await cmd('workbench.action.closeSidebar');
    await cmd('secondGlance.openOverview');
    await sleep(800);
    await snap('hero');
    await size(1180,958);
    await snap('hero-wide');
    await size(700,620);
    await cmd('vscode.moveViews',{viewIds:['secondGlance.changesView'],destinationId:'workbench.view.scm'});
    await sleep(750);
    async function drag(x,y,dx,dy){
        for(const [type,f] of [['mouseMoved',0],['mousePressed',0],['mouseMoved',0.5],['mouseMoved',1],['mouseReleased',1]]){
            await photo.call('Input.dispatchMouseEvent',{type,x:x+f*dx,y:y+f*dy,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
            await sleep(65);
        }
    }
    const side=await photo.bounds('.part.sidebar');
    await drag(side.right,side.top+70,340-side.width,0);
    const header=await photo.read(`[...document.querySelectorAll('.part.sidebar .pane-header')].find(n=>n.innerText.includes('待审')).getBoundingClientRect().top`);
    await drag(110,header,0,side.top+147-header);
    await photo.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:614,y:15});
    await sleep(450);
    await snap('committed','.part.sidebar');
    await cmd('workbench.action.closeSidebar');
    await cmd('secondGlance.openOverview');
    await sleep(600);
    await photo.enter();
    await wait(async()=>(await pending()).length===6,'Enter');
    await snap('overview-keys','.part.editor',362);
    const close=()=>cmd('workbench.action.closeAllEditors');
    await close();
    await cmd('secondGlance.keepAllChanges');
    const uri=name=>v.Uri.file(path.join(root,name));
    async function revise(name,text){
        save(root,name,text);
        await wait(async()=>(await pending()).some(([file,,content])=>file===name&&text===content),name);
    }
    async function compare(name,shot,fromGit){
        await close();
        await repo.status();
        if(fromGit)await cmd('git.openChange',uri(name));
        else await cmd('secondGlance.showNativeInlineDiff',uri(name).fsPath);
        await sleep(600);
        await cmd('cursorTop');
        console.log(v.window.tabGroups.activeTabGroup.activeTab?.label);
        await snap(shot,'.part.editor',shot==='word-git'?690:940);
    }
    const {rounds,rules,guide,revision}=scene;
    for(const text of rounds.slice(1,3)){
        await revise(rules,text);
        await cmd('secondGlance.openOverview');
        await sleep(650);
        const r=await photo.bounds('.part.editor');
        for(const type of ['mousePressed','mouseReleased'])
            await photo.call('Input.dispatchMouseEvent',{type,x:r.right-53,y:r.top+115,button:'left',clickCount:1});
        await wait(async()=>(await pending()).length===0,'keep round');
    }
    await close();
    await revise(rules,rounds[3]);
    assert.equal(git(root,'show','HEAD:'+rules),rounds[0]);
    assert.equal((await pending())[0][1],rounds[2]);
    assert.equal(api.getChangeBlocks(uri(rules).fsPath).length,3);
    await v.workspace.getConfiguration('editor').update('fontSize',25,v.ConfigurationTarget.Global);
    await v.workspace.getConfiguration('editor').update('lineHeight',36,v.ConfigurationTarget.Global);
    await size(700,990);
    await compare(rules,'round3-git',true);
    await compare(rules,'round3-sg',false);
    await close();
    await revise(guide,revision);
    await compare(guide,'word-git',true);
    await close();
    await v.workspace.getConfiguration('secondGlance').update('reviewMode','trackChanges',v.ConfigurationTarget.Global);
    const config=v.workspace.getConfiguration('editor');
    await config.update('scrollbar.vertical','hidden',v.ConfigurationTarget.Global);
    await config.update('scrollbar.verticalScrollbarSize',0,v.ConfigurationTarget.Global);
    // Markdown contributes wordWrap=on, so the wrap column must also be language specific.
    const markdown=v.workspace.getConfiguration('editor',{languageId:'markdown'});
    await markdown.update('wordWrapColumn',36,v.ConfigurationTarget.Global,true);
    await markdown.update('wordWrap','bounded',v.ConfigurationTarget.Global,true);
    await v.window.showTextDocument(uri(guide));
    await sleep(500);
    await snap('word','.part.editor',408);
    await config.update('scrollbar.vertical',undefined,v.ConfigurationTarget.Global);
    await config.update('scrollbar.verticalScrollbarSize',undefined,v.ConfigurationTarget.Global);
    await markdown.update('wordWrap',undefined,v.ConfigurationTarget.Global,true);
    await close();
    const editor=await v.window.showTextDocument(uri(scene.notes));
    editor.selection=new v.Selection(2,3,2,7);
    const thread=await cmd('secondGlance.addComment');
    const text='周日闭馆，也算一天吗？';
    const comment=await cmd('secondGlance.submitComment',{thread,text});
    assert.equal(comment.quote,'保留两天');
    const run=process.env.POST_RUN;
    const bin=path.join(run,'bin');
    const storage=path.join(run,'profile','User','workspaceStorage');
    const script=path.join(project,'out','cli.js');
    await require('../out/cliLauncher').installCliLaunchers(bin,process.execPath,script,storage);
    const cli=(...args)=>execFileSync(process.execPath,[script,...args],{cwd:root,encoding:'utf8',windowsHide:true,
        env:{...process.env,ELECTRON_RUN_AS_NODE:'1',SECOND_GLANCE_WORKSPACE_STORAGE:storage}});
    const [read]=JSON.parse(cli('comments','--json')).comments;
    assert.equal(read.id,comment.id);
    cli('reply',read.id,'--as','借阅助手','-m','不算。要改成『两个开放日』吗？');
    const shown=await wait(async()=>(await cmd('secondGlance.provideComments')).find(t=>t.comments.length===2),'agent reply');
    await shown.reveal(undefined,{focus:0});
    await sleep(650);
    await snap('comment','.part.editor',535);
    const terminal=v.window.createTerminal({
        name:'借阅小程序',cwd:root,shellPath:'pwsh.exe',
        shellArgs:['-NoLogo','-NoProfile','-NoExit','-Command',
            'Remove-Module PSReadLine -ErrorAction SilentlyContinue; [Console]::OutputEncoding = [Text.UTF8Encoding]::new(); function prompt { "> " }; Clear-Host'],
        env:{PATH:bin+path.delimiter+process.env.PATH,SECOND_GLANCE_COMMENTS:process.env.SECOND_GLANCE_COMMENTS}
    });
    terminal.show();
    await sleep(850);
    await cmd('workbench.action.toggleMaximizedPanel');
    await sleep(850);
    console.log('cols',terminal.dimensions?.columns);
    terminal.sendText('second-glance comments');
    await sleep(1800);
    await snap('comment-cli','.part.panel',480);
    terminal.dispose();
    photo.close();
};
