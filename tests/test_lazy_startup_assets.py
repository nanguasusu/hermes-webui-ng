"""Narrow startup feature-loading checks with fake network and terminal transport."""

from pathlib import Path
import shutil
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"


def _run(script):
    node = shutil.which("node")
    if not node:
        pytest.skip("Node is required for the asset-loading concurrency checks")
    result = subprocess.run(
        [node, "-"], input=script, cwd=ROOT, text=True, capture_output=True, timeout=15
    )
    assert result.returncode == 0, f"{result.stdout}\n{result.stderr}"
    assert result.stdout.strip() == "ok", "async fixture did not finish"


def test_insights_module_is_versioned_but_not_in_the_precache():
    html = (STATIC / "index.html").read_text()
    sw = (STATIC / "sw.js").read_text()
    routes = (ROOT / "api" / "routes.py").read_text()
    assert '<script src="static/insights.js' not in html
    assert 'data-insights-src="static/insights.js?v=__WEBUI_VERSION__"' in html
    precache = sw.split("const SHELL_ASSETS = [", 1)[1].split("];", 1)[0]
    assert "insights.js" not in precache
    on_demand = sw.split("const ON_DEMAND_ASSETS = [", 1)[1].split("];", 1)[0]
    assert "'./static/insights.js' + VQ" in on_demand
    assert "ON_DEMAND_ASSETS.includes(shellPath)" in sw
    versioned_assets = routes.split("_SHELL_ASSET_FILES:", 1)[1].split("def _shell_asset_stamp", 1)[0]
    assert '"insights.js"' in versioned_assets


def test_insights_lazy_open_deduplicates_script_and_recovers_after_failure():
    _run(r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const panels = fs.readFileSync('static/panels.js', 'utf8');
const loader = panels.split('// ── Lazy Insights panel entry points ──')[1].split('async function clearConversation(')[0];
const moduleScript = fs.readFileSync('static/insights.js', 'utf8');
const tags = [];
const apiCalls = [];
const box = {dataset: {insightsSrc: 'static/insights.js?v=test-shell'}, innerHTML: ''};
const ctx = vm.createContext({
  window: {}, URLSearchParams,
  document: {
    createElement: tag => ({tag, remove(){this.removed=true;}}),
    head: {appendChild: tag => tags.push(tag)},
    getElementById: () => null,
    querySelector: () => null,
  },
  $: id => id==='insightsContent'?box:null,
  t: key => key, esc: value => String(value),
  api: async url => {apiCalls.push(url);return {total_tokens: 121, daily_tokens: []};},
});
vm.runInContext(loader, ctx);
(async()=>{
  assert.equal(tags.length, 0);
  const a=ctx.loadInsights();
  const b=ctx.loadInsights(true);
  assert.equal(tags.length, 1);
  assert.equal(tags[0].src, 'static/insights.js?v=test-shell');
  assert.equal(apiCalls.length, 0);
  tags[0].onerror();
  await Promise.all([a,b]);
  assert.equal(tags[0].removed, true);
  assert.match(box.innerHTML, /insights_panel_load_failed/);
  const retry=ctx.loadInsights(true);
  assert.equal(tags.length, 2);
  vm.runInContext(moduleScript, ctx);
  tags[1].onload();
  await retry;
  assert.match(box.innerHTML, /insights-kpis/);
  assert.ok(apiCalls.includes('/api/insights?days=30'));
  await ctx.loadInsights();
  assert.equal(tags.length, 2);
  console.log('ok');
})().catch(err=>{console.error(err);process.exitCode=1;});
""")


def test_terminal_waits_for_xterm_shares_downloads_and_can_retry_or_cancel():
    _run(r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const terminal = fs.readFileSync('static/terminal.js','utf8');
const commands = fs.readFileSync('static/commands.js','utf8');
const command = 'async function cmdTerminal(){'+commands.split('async function cmdTerminal(){')[1].split('async function cmdNew(){')[0];
function fixture(){
  const tags=[], requests=[], toasts=[], elements=[];
  const surface={textContent:''};
  const panel={classList:{add(){},remove(){},toggle(){}},querySelector(){return null;}};
  class FakeTerminal {
    constructor(){this.cols=80;this.rows=24;this.addons=[];elements.push(this);}
    open(){} onData(){} focus(){} loadAddon(addon){this.addons.push(addon);}
  }
  class FakeSource { addEventListener(){} }
  const ctx=vm.createContext({
    URL, EventSource:FakeSource,
    window:{addEventListener(){}},
    document:{
      baseURI:'http://fixture/',documentElement:{classList:{contains:()=>false}},
      getElementById:()=>null,
      createElement:tag=>({tag,remove(){this.removed=true;}}),
      head:{appendChild:tag=>tags.push(tag)},
    },
    S:{session:{session_id:'fixture1',workspace:'/fixture'}},
    $:id=>id==='terminalSurface'?surface:id==='composerTerminalPanel'?panel:null,
    requestAnimationFrame:()=>1,setTimeout:()=>1,clearTimeout(){},
    getComputedStyle:()=>({getPropertyValue:()=>''}),
    showToast:message=>toasts.push(message),t:key=>key,
    api:async(path,opts)=>{requests.push([path,opts]);return {};},
  });
  vm.runInContext(terminal+'\n'+command,ctx);
  const starts=()=>requests.filter(([path])=>path==='/api/terminal/start');
  const css=()=>tags.find(tag=>tag.tag==='link');
  const core=()=>tags.filter(tag=>tag.src?.endsWith('/xterm.js')).at(-1);
  const loadedCore=()=>{ctx.window.Terminal=FakeTerminal;core().onload();};
  const loadAddons=()=>{
    ctx.window.FitAddon={FitAddon:class{fit(){}}};
    ctx.window.WebLinksAddon={WebLinksAddon:class{}};
    for(const tag of tags.filter(tag=>tag.src?.includes('xterm-addon'))) tag.onload();
  };
  return {ctx,tags,requests,toasts,elements,surface,starts,css,core,loadedCore,loadAddons};
}
async function tick(){for(let i=0;i<12;i++)await Promise.resolve();}
(async()=>{
  const f=fixture();
  assert.equal(f.tags.length,0);
  const first=f.ctx.cmdTerminal();
  await tick();
  assert.equal(f.tags.length,2);
  assert.equal(f.starts().length,0);
  assert.equal(f.surface.textContent,'loading');
  assert.equal(f.core().src,'static/vendor/xterm/5.3.0/lib/xterm.js');
  assert.equal(f.css().href,'static/vendor/xterm/5.3.0/css/xterm.css');
  assert.doesNotMatch(terminal,/cdn\.jsdelivr\.net/);
  await f.ctx.cmdTerminal();
  await f.ctx.restartComposerTerminal();
  assert.equal(f.tags.length,2);
  f.css().onload();
  f.core().onerror();
  await first;
  assert.equal(f.core().removed,true);
  assert.match(f.toasts.at(-1),/terminal_library_load_failed/);
  assert.equal(f.starts().length,0);
  const retry=f.ctx.restartComposerTerminal();
  await tick();
  assert.equal(f.tags.length,3); // don't fetch successful CSS again
  f.loadedCore();
  await tick();
  assert.equal(f.tags.length,5);
  assert.equal(f.starts().length,0);
  f.loadAddons();
  await retry;
  assert.equal(f.starts().length,1);
  assert.equal(f.elements[0].addons.length,2);
  assert.equal(f.surface.textContent,'');

  const g=fixture();
  const closing=g.ctx.cmdTerminal();
  await tick();
  await g.ctx.closeComposerTerminal();
  g.ctx.S.session={session_id:'fixture2',workspace:'/other-fixture'};
  const reopened=g.ctx.cmdTerminal();
  await tick();
  assert.equal(g.tags.length,2); // reopened pane coalesces in-flight downloads
  g.css().onload();
  g.loadedCore();
  await tick();
  g.loadAddons();
  await Promise.all([closing,reopened]);
  assert.equal(g.starts().length,1);
  assert.equal(JSON.parse(g.starts()[0][1].body).session_id,'fixture2');
  console.log('ok');
})().catch(err=>{console.error(err);process.exitCode=1;});
""")
