// Model catalogs, provider identity, persisted picker state, and the composer/Settings pickers.
// Classic script: load after ui.js (shared UI/state) and before its boot/session consumers.
// Keep model writes and explicit-pick evidence here; chat sends still delegate provider selection.

// Dynamic model labels -- populated by populateModelDropdown(), fallback to static map
let _dynamicModelLabels={};
window._configuredModelBadges=window._configuredModelBadges||{};

// ── Locale-independent model-id sort contract (#7528 round-3) ─────────────
// Shared with api/config.py `_natural_model_id_key`: NO localeCompare, no
// browser collation. Both sides run the identical token algorithm so ordering
// is deterministic across Python/JS boundaries:
//   1. lowercase the id;
//   2. split into digit runs and text runs (/\d+|[^\d]+/g);
//   3. digit vs digit: compare numeric value (strip leading zeros, compare
//      core length then core text), tie-break on raw run text (007 vs 7);
//   4. text vs text: compare Unicode code points;
//   5. digit run sorts before text run at the same position;
//   6. shorter run list sorts first when prefix-identical.
function _modelPickerContractRuns(value){
  return String(value==null?'':value).toLowerCase().match(/\d+|[^\d]+/g)||[];
}
function _modelPickerCompareRuns(a,b){
  const ad=/^\d+$/.test(a), bd=/^\d+$/.test(b);
  if(ad&&bd){
    const ac=(a.replace(/^0+/,'')||'0'), bc=(b.replace(/^0+/,'')||'0');
    if(ac.length!==bc.length) return ac.length<bc.length?-1:1;
    if(ac!==bc) return ac<bc?-1:1;
    if(a!==b) return a<b?-1:1;
    return 0;
  }
  if(!ad&&!bd){
    const la=[...a], lb=[...b];
    const common=Math.min(la.length,lb.length);
    for(let i=0;i<common;i++){
      const ca=la[i].codePointAt(0), cb=lb[i].codePointAt(0);
      if(ca!==cb) return ca<cb?-1:1;
    }
    if(la.length!==lb.length) return la.length<lb.length?-1:1;
    return 0;
  }
  return ad?-1:1;
}
function _modelPickerCompareContract(a,b){
  const ra=_modelPickerContractRuns(a), rb=_modelPickerContractRuns(b);
  const common=Math.min(ra.length,rb.length);
  for(let i=0;i<common;i++){
    const c=_modelPickerCompareRuns(ra[i],rb[i]);
    if(c!==0) return c;
  }
  if(ra.length!==rb.length) return ra.length<rb.length?-1:1;
  return 0;
}
// Provider-routing prefix handling: when a provider context IS known, strip
// ONLY the exact `@${provider}:` prefix (a bare split on ':' would eat a
// legit model suffix such as `model-a:free`). When it isn't, the common
// routing prefixes (@custom:, @provider:name:) are stripped once so named
// custom IDs still sort on the underlying model id.
function _modelPickerSortableId(entry,providerHint){
  let value=String(entry&&entry.value!=null?entry.value:(entry&&entry.id!=null?entry.id:entry)||'');
  const provider=String(
    providerHint||
    (entry&&entry.providerId)||
    (entry&&entry.provider_id)||
    (entry&&entry.parentElement&&entry.parentElement.dataset&&entry.parentElement.dataset.provider)||
    ''
  ).trim();
  if(value.startsWith('@')){
    if(provider){
      const prefix=`@${provider}:`;
      if(value.toLowerCase().startsWith(prefix.toLowerCase())) value=value.slice(prefix.length);
      else{
        // Known group provider but a different routed prefix (e.g. legacy
        // alias) — drop the first routing segment conservatively.
        const colon=value.indexOf(':');
        if(colon>=0) value=value.slice(colon+1);
      }
    }else{
      // No provider context: strip a single @...: routing segment so named
      // custom ids (e.g. @custom:name:model-a:free → name:model-a:free) still
      // compare on the part after the first colon, preserving model suffix
      // colons. Mirrors _providerFromModelValue semantics.
      const colon=value.indexOf(':');
      if(colon>=0) value=value.slice(colon+1);
    }
  }
  return value;
}
// Keep the historical name — populated by populateModelDropdown, fallback to static map
function _modelPickerSortValue(entry,providerHint){
  return _modelPickerSortableId(entry,providerHint);
}
function _compareModelPickerEntries(a,b,providerHint){
  const av=_modelPickerSortableId(a,providerHint);
  const bv=_modelPickerSortableId(b,providerHint);
  const c=_modelPickerCompareContract(av,bv);
  if(c!==0) return c;
  // Deterministic tie-break on raw ids (provider-qualified included).
  const rawA=String(a&&a.value!=null?a.value:(a&&a.id!=null?a.id:a)||'');
  const rawB=String(b&&b.value!=null?b.value:(b&&b.id!=null?b.id:b)||'');
  return _modelPickerCompareContract(rawA,rawB);
}
function _sortModelPickerEntries(items,providerHint){
  return Array.from(items||[]).sort((a,b)=>_compareModelPickerEntries(a,b,providerHint));
}
function _sortModelPickerOptions(group){
  if(!group||!group.children) return;
  const select=group.closest?group.closest('select'):null;
  // Moving <option> nodes re-parents them, and a <select> keeps its selection
  // by VALUE, not by node. Reordering therefore resets `selectedIndex` to the
  // first option whenever the selected value's node moves — so "Show all"
  // followed by picking another model silently stayed on the old session model
  // (the unchanged-selection early return then saw a different value). Restore
  // by OBJECT, never by value: a value match can lose the provider identity of
  // routed twins that share a bare model id.
  let selectedOption=null;
  if(select&&typeof select.selectedOptions!=='undefined'&&select.selectedOptions&&select.selectedOptions.length){
    selectedOption=select.selectedOptions[0];
  }
  const options=Array.from(group.children).filter(option=>option&&option.tagName==='OPTION');
  // #7528 owner option B: custom/aggregator groups (`custom`, `custom:<name>`)
  // are natural-sorted whole. Built-in provider groups keep their curated
  // catalog options in place and natural-sort only the appended `extra`
  // options (live /v1/models rows, Show-more overflow) as one block after
  // them. Mirrors api/config.py `_sort_picker_group_models`.
  const _groupPid=String((group.dataset&&group.dataset.provider)||'').trim().toLowerCase();
  const _isExtraOption=option=>!!(option.dataset&&option.dataset.extra);
  const ordered=(_groupPid==='custom'||_groupPid.startsWith('custom:'))
    ? _sortModelPickerEntries(options)
    : options.filter(option=>!_isExtraOption(option)).concat(_sortModelPickerEntries(options.filter(_isExtraOption)));
  if(typeof group.replaceChildren==='function'){
    group.replaceChildren(...ordered);
  }else if(Array.isArray(group.children)){
    // Lightweight DOMs used by the picker regression driver expose children as
    // an Array. Reorder that array directly so the fallback does not duplicate
    // options by calling their simplified appendChild implementation.
    group.children.splice(0,group.children.length,...ordered);
    for(const option of ordered){
      option.parentElement=group;
      if('parentNode' in option) option.parentNode=group;
    }
  }else{
    for(const option of ordered) group.appendChild(option);
  }
  if(select&&selectedOption){
    // #7528 [CORE]: look the captured option up in the WHOLE select, not just
    // this group. Sorting a second group re-orders its own <optgroup> and
    // leaves the other groups' options in place, so a selection living in a
    // different group is still in `select.options` but is no longer in
    // `group.children` — the old membership check then cleared the selection.
    const allOptions='options' in select?Array.from(select.options):Array.from(group.children);
    if(allOptions.indexOf(selectedOption)>=0){
      selectedOption.selected=true;
      if('selectedIndex' in select) select.selectedIndex=allOptions.indexOf(selectedOption);
    }else if('selectedIndex' in select){
      select.selectedIndex=-1;
    }
  }else if(select&&'selectedIndex' in select){
    // #7528 [SILENT]: a zero-add live refresh on an initially unselected
    // picker must keep it unselected. `selectedOption` is null here, so the
    // restore above is skipped entirely and the browser is free to keep (or
    // adopt) whatever index the re-rendered options left behind — observed as
    // selectedIndex=-1 becoming a real model, which a later Settings save then
    // persists as the default. Master preserves the empty selection.
    select.selectedIndex=-1;
  }
}
const MODEL_STATE_KEY='hermes-webui-model-state';
const PENDING_SESSION_MODEL_PREFIX='hermes-webui-pending-session-model:';
const PENDING_SESSION_MODEL_MAX_AGE_MS=10*60*1000;

// ── Smart model resolver ────────────────────────────────────────────────────
// Finds the best matching option value in a <select> for a given model ID.
// Handles mismatches like 'claude-sonnet-4-6' vs 'anthropic/claude-sonnet-4.6'.
// When a preferred provider is supplied, duplicate normalized IDs prefer that
// provider's option so Settings/profile rehydration doesn't snap back to the
// first colliding entry.
function _getOptionProviderId(opt){
  if(!opt) return '';
  if(opt.dataset && opt.dataset.provider) return opt.dataset.provider;
  const group=opt.parentElement;
  if(group && group.tagName==='OPTGROUP' && group.dataset && group.dataset.provider){
    return group.dataset.provider;
  }
  const value=String(opt.value||'');
  if(value.startsWith('@') && value.includes(':')){
    // Non-greedy parse for @custom:<slug>:<model> — provider is the slug only.
    // Preserves endpoint-style host:port custom slugs (e.g. custom:localhost:11434)
    // while keeping colon-bearing model ids (e.g. @custom:backup:model-a:free -> custom:backup).
    if(value.startsWith('@custom:')){
      const afterCustom=value.substring('@custom:'.length);
      const parts=afterCustom.split(':');
      if(parts.length>=3 && /^\d+$/.test(parts[1])){
        const port=parseInt(parts[1], 10);
        const host=parts[0];
        const hl=host.toLowerCase();
        if(port>=1 && port<=65535 && (hl==='localhost' || host.includes('.'))){
          return 'custom:'+host+':'+parts[1];
        }
      }
      const firstColon=afterCustom.indexOf(':');
      if(firstColon>=0) return 'custom:'+afterCustom.substring(0,firstColon);
      return 'custom:'+afterCustom;
    }
    // Other @provider:model — provider is up to first colon
    return value.slice(1,value.indexOf(':'));
  }
  return '';
}
function _providerFromModelValue(modelId){
  const value=String(modelId||'').trim();
  if(value.startsWith('@')&&value.includes(':')){
    // Non-greedy parse for @custom:<slug>:<model> — provider is the slug only.
    // Preserves endpoint-style host:port custom slugs (e.g. custom:localhost:11434)
    // while keeping colon-bearing model ids (e.g. @custom:backup:model-a:free -> custom:backup).
    if(value.startsWith('@custom:')){
      const afterCustom=value.substring('@custom:'.length);
      const parts=afterCustom.split(':');
      if(parts.length>=3 && /^\d+$/.test(parts[1])){
        const port=parseInt(parts[1], 10);
        const host=parts[0];
        const hl=host.toLowerCase();
        if(port>=1 && port<=65535 && (hl==='localhost' || host.includes('.'))){
          return 'custom:'+host+':'+parts[1];
        }
      }
      const firstColon=afterCustom.indexOf(':');
      if(firstColon>=0) return 'custom:'+afterCustom.substring(0,firstColon);
      return 'custom:'+afterCustom;
    }
    // Other @provider:model — provider is up to first colon
    return value.slice(1,value.indexOf(':'));
  }
  return '';
}
function _modelPickerOptionIdentity(modelId, providerId){
  let value=String(modelId||'');
  const provider=String(providerId||'').trim();
  if(provider.toLowerCase()==='openrouter'){
    const prefix='@openrouter:';
    return (value.toLowerCase().startsWith(prefix)?value.substring(prefix.length):value).toLowerCase();
  }
  if(value.startsWith('@')&&value.includes(':')){
    const exactPrefix=provider ? `@${provider}:` : '';
    if(exactPrefix && value.toLowerCase().startsWith(exactPrefix.toLowerCase())){
      value=value.substring(exactPrefix.length);
    }else if(value.startsWith('@custom:')){
      const afterCustom=value.substring('@custom:'.length);
      const parts=afterCustom.split(':');
      let splitAt=-1;
      if(parts.length>=3 && /^\d+$/.test(parts[1])){
        const port=parseInt(parts[1], 10);
        const host=parts[0];
        const hl=host.toLowerCase();
        if(port>=1 && port<=65535 && (hl==='localhost' || host.includes('.'))){
          splitAt=parts[0].length + 1 + parts[1].length;
        }
      }
      if(splitAt<0) splitAt=afterCustom.indexOf(':');
      value=splitAt>=0 ? afterCustom.substring(splitAt+1) : afterCustom;
    }else{
      value=value.substring(value.indexOf(':')+1);
    }
  }
  return value.replace(/-/g,'.').toLowerCase();
}
function _deduplicateModelPickerOptions(sel,selectedValue){
  if(!sel||!sel.querySelectorAll) return 0;
  let removed=0;
  for(const group of sel.querySelectorAll('optgroup')){
    const options=Array.from(group.children||[]).filter(opt=>opt&&opt.tagName==='OPTION');
    const byIdentity=new Map();
    for(const opt of options){
      const provider=String(_getOptionProviderId(opt)||'').toLowerCase();
      const value=String(opt.value||'');
      const identity=_modelPickerOptionIdentity(value,provider);
      if(!identity) continue;
      if(!byIdentity.has(identity)) byIdentity.set(identity,[]);
      byIdentity.get(identity).push(opt);
    }
    for(const candidates of byIdentity.values()){
      if(candidates.length<2) continue;
      const selected=candidates.find(opt=>opt.value===selectedValue);
      const routable=candidates.find(opt=>String(opt.value||'').startsWith('@'));
      const survivor=selected||routable||candidates[0];
      for(const opt of candidates){
        if(opt===survivor) continue;
        group.removeChild(opt);
        removed++;
      }
    }
  }
  return removed;
}
function _providerSkipsModelMismatchWarning(providerId){
  const p=String(providerId||'').toLowerCase();
  return !p||p==='custom'||p.startsWith('custom:')||p==='openrouter';
}
function _providerDefersMissingModelFallback(providerId){
  const p=String(providerId||'').toLowerCase();
  // Named custom providers and OpenRouter can legitimately route vendor-prefixed
  // model IDs that are not present in the current static catalog. Do not
  // silently rewrite those sessions to the default just because the option has
  // not been hydrated yet (#2405).
  return p.startsWith('custom:')||p==='openrouter';
}
function _modelStateForSelect(sel, modelId){
  const value=String(modelId||'').trim();
  if(!value) return {model:'',model_provider:null};
  const explicitProvider=_providerFromModelValue(value);
  if(explicitProvider){
    const selected=sel&&sel.options
      ?Array.from(sel.options).find(o=>String(o.value||'')===value)
      :null;
    const routedModel=selected&&selected.dataset&&selected.dataset.model;
    // Read the provider from the matched option's authoritative data-provider
    // rather than re-parsing the value at its LAST colon: a colon-bearing model
    // id (e.g. model-a:free) synthesized as @custom:backup:model-a:free would
    // otherwise mis-parse to provider "custom:backup:model-a" (#6221 re-gate).
    const routedProvider=selected?String(_getOptionProviderId(selected)||'').trim():'';
    // Normally-rendered catalog options only carry the qualified
    // @<provider>:<model> value — data-model is set solely by the fallback
    // injection path (_ensureModelOptionInDropdown). When it is missing, strip
    // the leading @<provider>: prefix instead of storing the raw dropdown
    // value as the model id (#6884, #7860).
    //
    // The prefix must come from the option metadata's authoritative provider
    // (routedProvider), NOT from explicitProvider: the latter re-parses the
    // value at its LAST colon, so a colon-bearing model id like
    // @custom:backup:model-a:free would otherwise strip to just "free"
    // (re-gate on the #6221 family).
    //
    // The strip is NOT limited to custom providers: any provider that renders
    // its options as @<provider>:<model> would otherwise persist the provider
    // twice (once in model, once in model_provider) and the upstream answers
    // 404 Model-not-found (#7860). A qualified id whose prefix belongs to a
    // DIFFERENT provider than the option's own metadata is left intact — that
    // is a real provider namespace (#1771), and stripping it would silently
    // re-route the selection to the group's provider.
    const effectiveProvider=routedProvider||explicitProvider;
    const effectiveProviderLc=effectiveProvider.toLowerCase();
    const isCustomProvider=effectiveProviderLc==='custom'||effectiveProviderLc.startsWith('custom:');
    const explicitPrefix=`@${effectiveProvider}:`;
    const valueCarriesPrefix=value.toLowerCase().startsWith(explicitPrefix.toLowerCase());
    // Two ways the leading @<provider>: prefix is a genuine duplication we must
    // strip:
    //  (a) a custom provider's qualified id (#6884, and the value-encoded
    //      variant where the option is missing from the catalog), or
    //  (b) the dropdown rendered the option with a provider prefix that the
    //      option's own metadata repeats (#7860: a non-default provider such
    //      as @claude-subscription-…:claude-sonnet-5[1m] used to persist the
    //      provider twice — once in `model`, once in `model_provider` — and
    //      the upstream answered 404 Model-not-found).
    // Anything else keeps the qualified form: a namespace like
    // @safe:gpt-4o-mini is a real provider namespace and must be preserved
    // (#1771). The account's configured default (window._defaultModel, e.g.
    // "@safe:gpt-4o-mini") is the canonical standing default of the active
    // provider — it is the session model on a missing/unknown-model fallback,
    // not a catalog group's option, so it must NOT be stripped even though its
    // own prefix happens to match the routed group provider.
    const configuredDefault=(typeof window!=='undefined'&&window&&window._defaultModel)?String(window._defaultModel||'').trim():'';
    const isConfiguredDefault=!!configuredDefault&&value.toLowerCase()===configuredDefault.toLowerCase();
    // #7865 CORE (Codex): the second disjunct is gone. It stripped the
    // @<provider>: prefix for ANY provider whose dropdown option carried one,
    // on the reasoning that the prefix was then a duplication of
    // model_provider. It is not: for a non-custom provider the qualified form is
    // the session's model, and stripping it persisted the pair
    // ``mistral-large`` / ``removed`` — a model id no provider owns plus a
    // provider the account no longer has. The server fast path accepts that
    // pair unchanged, and the installed Agent then raises
    // ``AuthError: Unknown provider 'removed'`` on the next send, so a session
    // whose provider was removed stopped recovering at all.
    //
    // Only a CUSTOM provider's qualified id is a genuine duplication: the
    // custom namespace encodes the provider inside the model id itself, so
    // keeping both repeats it and the upstream answers 404 Model-not-found.
    // Non-custom @provider:model qualifiers stay in session state; stripping
    // belongs at the native/Gateway provider-call boundaries, which is where it
    // already happens.
    const prefixIsDuplicated=!isConfiguredDefault&&isCustomProvider&&valueCarriesPrefix;
    const strippedModel=prefixIsDuplicated
      ?value.slice(explicitPrefix.length)
      :value;
    return {model:routedModel||strippedModel||value,model_provider:effectiveProvider};
  }
  // Resolve the provider from the option whose VALUE matches the requested
  // model — never blindly from sel.selectedOptions[0] (#5567). During a profile
  // /tab switch or a model-list rebuild the dropdown transiently still has the
  // PREVIOUS profile's default option selected (e.g. an ollama model), so reading
  // selectedOptions[0] would stamp that foreign provider onto a model it doesn't
  // own — which is then persisted into the session's model_provider and re-sent
  // on every turn, bricking it with a "Provider 'X'…no API key" error for a
  // provider the session never used.
  let opt=null;
  const selected=sel&&sel.selectedOptions&&sel.selectedOptions[0];
  // Prefer the currently-selected option ONLY when it actually is the requested
  // model — this preserves the user's exact pick in the same-value/different-
  // provider collision case (two providers offering the same model id).
  if(selected&&String(selected.value||'')===value){
    opt=selected;
  }else if(sel&&sel.options){
    opt=Array.from(sel.options).find(o=>String(o.value||'')===value)||null;
  }
  const provider=String(_getOptionProviderId(opt)||'').trim();
  return {model:value,model_provider:(provider&&provider!=='default')?provider:null};
}
function _captureModelDropdownSelection(sel){
  if(!sel||!sel.value) return null;
  try{
    const state=_modelStateForSelect(sel,sel.value);
    if(state&&state.model) return state;
  }catch(_){}
  return {model:String(sel.value||''),model_provider:null};
}
// #7860/#7865: the picker's own "the user picked this here" evidence, kept
// SEPARATE from the _pendingSessionModel family (that one is consumed by send()
// and gone after the first turn). The send-path precedence needs the opposite
// lifetime: a marker that says "the dropdown selection was authored by the user
// for THIS session, after this session loaded", so a matching dropdown option
// may override a loaded session's provider. Without it, any selection that the
// catalog repaint leaves in the box (e.g. session restore syncs the topbar
// before the catalog refresh — sessions.js ~2535 — and another provider's
// identically-valued option ends up selected) would hijack the provider.
function _pickerExplicitPickKey(sessionId){
  return 'hermes-webui-explicit-picker-pick:'+String(sessionId||'');
}
function _rememberExplicitPickerPick(sessionId, value, provider){
  const sid=String(sessionId||'').trim();
  const val=String(value||'').trim();
  if(!sid||!val) return;
  try{
    sessionStorage.setItem(_pickerExplicitPickKey(sid), JSON.stringify({
      value:val,
      model_provider:provider?String(provider):null,
    }));
  }catch(_){}
}
function _readExplicitPickerPick(sessionId){
  const sid=String(sessionId||'').trim();
  if(!sid) return null;
  try{
    const raw=sessionStorage.getItem(_pickerExplicitPickKey(sid));
    if(!raw) return null;
    const parsed=JSON.parse(raw);
    const value=String(parsed&&parsed.value||'').trim();
    if(!value) return null;
    return {
      value,
      model_provider:parsed&&parsed.model_provider?String(parsed.model_provider):null,
    };
  }catch(_){
    return null;
  }
}
function _clearExplicitPickerPick(sessionId){
  const sid=String(sessionId||'').trim();
  if(!sid) return;
  try{sessionStorage.removeItem(_pickerExplicitPickKey(sid));}catch(_){}
}
function _modelProviderForSend(modelId){
  const model=String(modelId||'').trim();
  if(!model) return null;
  // An explicit provider embedded in a qualified id (@provider:model) is
  // authoritative. (#7860, unchanged)
  const explicitProvider=typeof _providerFromModelValue==='function'
    ? _providerFromModelValue(model)
    : '';
  if(explicitProvider) return explicitProvider;
  // The dropdown's option provider may win over a loaded session's provider
  // ONLY with evidence the user picked in the dropdown for THIS session —
  // the session-scoped explicit-pick marker written by the picker's change
  // handler. A bare dropdown match alone is NOT evidence: after a session
  // restore the catalog repaint can leave another provider's identically-
  // valued option selected (e.g. gpt-5.5 offered by both OpenAI and OpenAI
  // Codex), and letting that win routes the turn to a provider the user
  // never picked (#7865, maintainer-flagged CORE regression). Always scoped
  // to the ACTIVE session so a marker left over from another session can't
  // authorize an override here.
  const sel=typeof $==='function' ? $('modelSelect') : null;
  const activeSid=(S&&S.session&&S.session.session_id)||null;
  const sessionProvider=(S&&S.session&&S.session.model_provider)||null;
  const pick=(typeof _readExplicitPickerPick==='function')
    ? _readExplicitPickerPick(activeSid)
    : null;
  // The gate only guards the session's own provider: without a loaded session
  // provider there is nothing to protect, and master's behavior (the dropdown
  // wins when its option matches the sent model) is preserved for the empty
  // composer / new-session case.
  if(sel&&(!sessionProvider||pick)&&String(sel.value||'').trim()===model
     &&(!pick||String(pick.value||'').trim()===model)
     &&typeof _modelStateForSelect==='function'){
    try{
      const dropdownState=_modelStateForSelect(sel,sel.value);
      if(dropdownState&&String(dropdownState.model||'').trim()===model){
        const dropdownProvider=dropdownState.model_provider;
        // #7865: the marker is evidence of WHICH option the user picked, not
        // just that some pick happened. A stale marker (surviving a reload, see
        // the loadSession target-sid clear) authorizes the dropdown only when
        // the option now selected is still the very provider that was picked.
        // If the catalog repaint left a different provider's identically-valued
        // option selected (gpt-5.5 offered by both openai and openai-codex),
        // the pick must NOT authorize that wrong provider — fall through to the
        // session's own provider instead.
        const pickProvider=pick?String(pick.model_provider||'').trim().toLowerCase():'';
        const dropdownProviderLc=String(dropdownProvider||'').trim().toLowerCase();
        const pickAuthorizes=!pick||!!dropdownProviderLc&&!!pickProvider&&pickProvider===dropdownProviderLc;
        if(dropdownProvider&&pickAuthorizes) return dropdownProvider;
      }
    }catch(_){}
  }
  if(sessionProvider) return sessionProvider;
  if(typeof _readPersistedModelState==='function'){
    try{
      const persisted=_readPersistedModelState();
      if(persisted&&String(persisted.model||'').trim()===model){
        return persisted.model_provider||null;
      }
    }catch(_){}
  }
  return null;
}
function _reconcileModelDropdownSelection(sel,data,previousState,opts){
  if(!sel) return null;
  const activeSession=(typeof S!=='undefined'&&S&&S.session)?S.session:null;
  // Fresh boot is the only path where the profile/server default intentionally
  // beats a browser-persisted or static fallback value. Every other model-list
  // rebuild should preserve the loaded session model or the user's current
  // in-page selection when it still exists in the refreshed catalog.
  const shouldApplyBootDefault=!!(opts&&opts.preferProfileDefaultOnFreshBoot);

  // Helper: apply the requested model, but if it is missing from the current
  // catalog (cross-provider selection after a partial/timed-out rebuild), inject
  // it as a custom option instead of returning null and letting the browser
  // silently snap to the first <option>. _ensureModelOptionInDropdown already
  // tries _applyModelToDropdown first, so delegate to it (single scan) and keep
  // the plain-apply fallback for the unlikely case it is unavailable.
  const _applyOrEnsure = function(modelId, providerId) {
    if (typeof _ensureModelOptionInDropdown === 'function') {
      return _ensureModelOptionInDropdown(modelId, sel, providerId);
    }
    return _applyModelToDropdown(modelId, sel, providerId);
  };

  if(shouldApplyBootDefault && data&&data.default_model && !(activeSession&&activeSession.model)){
    return _applyOrEnsure(data.default_model, data.active_provider||null);
  }
  if(activeSession&&activeSession.model){
    return _applyOrEnsure(activeSession.model, activeSession.model_provider||null);
  }
  if(previousState&&previousState.model){
    return _applyOrEnsure(previousState.model, previousState.model_provider||null);
  }
  return null;
}
function _providerQualifiedModelValueForSelect(sel, modelId){
  return _modelStateForSelect(sel,modelId).model;
}
function _readPersistedModelState(){
  try{
    const raw=localStorage.getItem(MODEL_STATE_KEY);
    if(raw){
      const parsed=JSON.parse(raw);
      if(parsed&&parsed.model){
        return {
          model:String(parsed.model||''),
          model_provider:parsed.model_provider?String(parsed.model_provider):(_providerFromModelValue(parsed.model)||null),
        };
      }
    }
  }catch(_){}
  const legacy=localStorage.getItem('hermes-webui-model');
  if(!legacy) return null;
  return {model:legacy,model_provider:_providerFromModelValue(legacy)||null};
}
function _writePersistedModelState(model, modelProvider){
  const value=String(model||'').trim();
  const provider=modelProvider?String(modelProvider).trim():(_providerFromModelValue(value)||null);
  if(!value){
    localStorage.removeItem('hermes-webui-model');
    localStorage.removeItem(MODEL_STATE_KEY);
    return;
  }
  localStorage.setItem('hermes-webui-model', value);
  try{
    localStorage.setItem(MODEL_STATE_KEY, JSON.stringify({model:value,model_provider:provider||null}));
  }catch(_){}
}
function _clearPersistedModelState(){
  localStorage.removeItem('hermes-webui-model');
  localStorage.removeItem(MODEL_STATE_KEY);
}
function _pendingSessionModelKey(sessionId){
  return PENDING_SESSION_MODEL_PREFIX+String(sessionId||'');
}
function _rememberPendingSessionModel(sessionId, model, modelProvider){
  const sid=String(sessionId||'').trim();
  const value=String(model||'').trim();
  if(!sid||!value) return;
  const provider=modelProvider?String(modelProvider).trim():(_providerFromModelValue(value)||null);
  try{
    sessionStorage.setItem(_pendingSessionModelKey(sid), JSON.stringify({
      model:value,
      model_provider:provider||null,
      saved_at:Date.now(),
    }));
  }catch(_){}
}
function _readPendingSessionModel(sessionId){
  const sid=String(sessionId||'').trim();
  if(!sid) return null;
  try{
    const raw=sessionStorage.getItem(_pendingSessionModelKey(sid));
    if(!raw) return null;
    const parsed=JSON.parse(raw);
    const model=String(parsed&&parsed.model||'').trim();
    if(!model){
      sessionStorage.removeItem(_pendingSessionModelKey(sid));
      return null;
    }
    const savedAt=Number(parsed.saved_at||0);
    if(savedAt&&Date.now()-savedAt>PENDING_SESSION_MODEL_MAX_AGE_MS){
      sessionStorage.removeItem(_pendingSessionModelKey(sid));
      return null;
    }
    return {
      model,
      model_provider:parsed&&parsed.model_provider?String(parsed.model_provider):(_providerFromModelValue(model)||null),
    };
  }catch(_){
    try{sessionStorage.removeItem(_pendingSessionModelKey(sid));}catch(__){}
    return null;
  }
}
function _clearPendingSessionModel(sessionId){
  const sid=String(sessionId||'').trim();
  if(!sid) return;
  try{sessionStorage.removeItem(_pendingSessionModelKey(sid));}catch(_){}
}
// #5924: the recovery-send deliberate-pick signal. Returns {model, model_provider}
// ONLY when the active session's own model is a genuine non-default pick vs the
// profile default — the same signal send()'s persistent-pick path (_isCrossProviderPick)
// uses, generalized to same-provider non-default picks too. Used by the recovery
// paths (cmdRetry / submitEdit) to decide whether to re-arm the single-shot
// explicit-pick marker: the marker is consumed by the failed send before we reach
// recovery, so we can't read it back, and comparing _chatPayloadModel() to itself
// either false-negatives (an already-applied pick looks unchanged) or false-positives
// (provider inference manufactures a "change"). A non-default session model is the
// durable, inference-free evidence of a real pick. Returns null (no re-arm → the
// server's compatible-model resolution runs) when the session is on the default.
function _deliberateSessionModelPick(sessionId){
  if(!S.session||S.session.session_id!==sessionId) return null;
  const model=String(S.session.model||'').trim();
  if(!model) return null;
  // Require SESSION-OWNED provider evidence — a stored model_provider on the
  // session itself. Do NOT infer a provider from the model string: an
  // unreachable/renamed model like "@removed:mistral-large" with no stored
  // provider must NOT count as a deliberate pick (round-2/3 false-positive).
  const provider=S.session.model_provider?String(S.session.model_provider).trim():'';
  if(!provider) return null;
  // Require a KNOWN profile default to compare against. If we don't know the
  // default (empty window._defaultModel), we can't prove this is a non-default
  // pick, so fail closed → no re-arm (server compatible-model resolution runs).
  const defaultModel=(typeof window!=='undefined'&&window._defaultModel)?String(window._defaultModel):'';
  const activeProvider=(typeof window!=='undefined'&&window._activeProvider)?String(window._activeProvider):'';
  if(!defaultModel||!activeProvider) return null;
  // Non-default = a different model OR a different provider than the profile
  // default. A session sitting exactly on the profile default is NOT a pick.
  const isDefault=(model===defaultModel)&&(provider===activeProvider);
  if(isDefault) return null;
  return {model, model_provider:provider};
}
// #5924: re-arm the single-shot explicit-pick marker from a recovery pick, but
// ONLY if it's still safe at fire time. Guards the SILENT same-session race where
// the user changes the model DURING the recovery's awaits: (1) the session must
// still be the captured one; (2) the session's CURRENT model/provider must still
// equal the captured pick (a mid-flight change means the pick is stale — skip);
// (3) never clobber a NEWER pending marker (an onchange during the await already
// wrote the authoritative one). Returns true if it re-armed.
function _reArmRecoveryPick(sessionId, pick){
  if(!pick||!pick.model) return false;
  if(!S.session||S.session.session_id!==sessionId) return false;
  // Current session state must still match the captured pick (no mid-flight change).
  if(String(S.session.model||'')!==String(pick.model||'')
     ||String(S.session.model_provider||'')!==String(pick.model_provider||'')) return false;
  // Do not overwrite a newer marker written by an onchange during the await.
  if(typeof _readPendingSessionModel==='function'){
    const existing=_readPendingSessionModel(sessionId);
    if(existing&&existing.model
       &&(String(existing.model)!==String(pick.model)
          ||String(existing.model_provider||'')!==String(pick.model_provider||''))) return false;
  }
  if(typeof _rememberPendingSessionModel==='function'){
    _rememberPendingSessionModel(sessionId, pick.model, pick.model_provider);
    return true;
  }
  return false;
}
function _applyPendingSessionModelForSession(sessionId){
  if(!S.session||S.session.session_id!==sessionId) return false;
  const pending=_readPendingSessionModel(sessionId);
  if(!pending) return false;
  const sameModel=String(S.session.model||'')===pending.model;
  const sameProvider=String(S.session.model_provider||'')===String(pending.model_provider||'');
  if(sameModel&&sameProvider){
    _clearPendingSessionModel(sessionId);
    return false;
  }
  S.session.model=pending.model;
  S.session.model_provider=pending.model_provider||null;
  const retry=_persistSessionModelCorrection(pending.model,pending.model_provider||null,{propagateErrors:true});
  if(retry&&typeof retry.then==='function'){
    retry.then(()=>_clearPendingSessionModel(sessionId)).catch(()=>{});
  }
  return true;
}
function _findModelInDropdown(modelId, sel, preferredProviderId){
  if(!modelId||!sel) return null;
  const options=Array.from(sel.options);
  const opts=options.map(o=>o.value);
  // 0. Exact match — highest priority when it doesn't conflict with a
  // cross-provider preference (#3360, guarded for #1228/#1313).
  // When all models share the same provider (e.g. a custom proxy),
  // normalization can collapse distinct multi-slash IDs to the same key
  // and options.find() returns whichever appears first in the DOM instead
  // of the exact value.  But when the exact option belongs to a *different*
  // provider than the preferred one, we must fall through to the provider-
  // aware match so rehydration doesn't snap to the wrong provider row.
  if(opts.includes(modelId)){
    const exactOpt=options.find(o=>o.value===modelId);
    const exactProv=exactOpt?_getOptionProviderId(exactOpt).toLowerCase():'';
    const pref=String(preferredProviderId||'').toLowerCase();
    if(!pref || !exactProv || exactProv===pref) return modelId;
  }
  // 1. Restore lookup keeps the older hierarchy-preserving matcher instead of
  // the picker-dedup identity, so missing qualified models do not substitute a
  // different suffix-sharing sibling.
  const norm=s=>String(s||'')
    .toLowerCase()
    .replace(/^@([^:]+:)+/,'')
    .replace(/^[^/]+\//,'')
    .replace(/-/g,'.');
  const target=norm(modelId);
  let explicitProvider='';
  const rawModel=String(modelId||'');
  if(rawModel.startsWith('@')&&rawModel.includes(':')){
    explicitProvider=rawModel.slice(1,rawModel.lastIndexOf(':'));
  }
  const preferred=String(preferredProviderId||explicitProvider||'').toLowerCase();
  const isOpenRouterRoute=preferred==='openrouter'&&(rawModel.includes('/')||rawModel.startsWith('@'));
  if(preferred){
    if(isOpenRouterRoute||preferred==='custom'||preferred.startsWith('custom:')){
      // Match the full routed ID. OpenRouter's slash IDs are exact; custom
      // providers retain their legacy dash/dot spelling compatibility.
      const routeNorm=value=>{
        let routed=String(value||'');
        const prefix=`@${preferred}:`;
        if(routed.toLowerCase().startsWith(prefix)) routed=routed.slice(prefix.length);
        const normalized=routed.toLowerCase();
        return isOpenRouterRoute?normalized:normalized.replace(/-/g,'.');
      };
      const providerOptions=options.filter(o=>_getOptionProviderId(o).toLowerCase()===preferred);
      if(isOpenRouterRoute){
        const exactRoute=value=>{
          let routed=String(value||'');
          const prefix=`@${preferred}:`;
          if(routed.toLowerCase().startsWith(prefix.toLowerCase())) routed=routed.slice(prefix.length);
          return routed.toLowerCase();
        };
        const exactProviderMatch=providerOptions.find(o=>exactRoute(o.value)===exactRoute(rawModel));
        if(exactProviderMatch) return exactProviderMatch.value;
      }
      const providerMatch=providerOptions.find(o=>routeNorm(o.value)===routeNorm(rawModel));
      if(providerMatch) return providerMatch.value;
      if(isOpenRouterRoute) return null;
      // Legacy sessions may store only the bare suffix of a routed custom
      // option. Preserve #6195's provider-hinted repair, but only for an
      // explicit @provider: row; an unwrapped slash ID belongs to the active
      // endpoint and must not substitute for a distinct bare model.
      if(!rawModel.includes('/')&&!rawModel.startsWith('@')){
        const prefix=`@${preferred}:`;
        const suffixMatches=providerOptions.filter(o=>
          String(o.value||'').toLowerCase().startsWith(prefix)
          &&norm(o.value)===target
        );
        if(suffixMatches.length===1) return suffixMatches[0].value;
      }
      return null;
    }
    const providerMatch=options.find(o=>norm(o.value)===target&&_getOptionProviderId(o).toLowerCase()===preferred);
    if(providerMatch) return providerMatch.value;
  }
  // 2. Normalized match — but ONLY when unambiguous. If the bare id
  // matches across multiple provider groups AND no provider hint is
  // available, return null instead of snapping to the first group's
  // option. This prevents a deliberate non-default pick from reverting
  // to the default provider on re-render (#6195).
  const exact=opts.find(o=>norm(o)===target);
  if(exact){
    const normMatches=options.filter(o=>norm(o.value)===target);
    if(normMatches.length>1 && !preferred && !explicitProvider && !rawModel.includes('/')){
      return null;  // ambiguous bare id — caller must inject the correct option
    }
    return exact;
  }
  // If the request is provider-qualified (either explicit @provider:model or
  // a slash-qualified vendor/model id), do NOT fuzzy-match a sibling model
  // once exact/provider-aware lookup failed. Returning null lets the caller
  // preserve the raw typed value instead of snapping to the closest catalog
  // entry. This keeps uncatalogued models routable instead of silently turning
  // them into a nearby curated sibling.
  if(rawModel.startsWith('@')||rawModel.includes('/')) return null;
  // 3. Prefix/substring: require the candidate to start with the FULL normalized target
  // (not a truncated base). This avoids false matches like gpt.5.5 → gpt.5.4.mini (#1188).
  // Only fall back to the shorter base form if target itself is very short (a bare root
  // like "gpt" or "claude") where stripping would be a no-op anyway.
  const base=target.replace(/\.\d+$/,'');  // strip trailing version number
  const useBase=base.length<=4||base===target; // bare root — stripping changed nothing meaningful
  const prefixTarget=useBase?base:target;
  // When the typed target is a COMPLETE versioned name (ends in a digit, e.g.
  // "mimo-v2.5" → norm "mimo.v2.5"), a prefix hit on a longer option is only
  // legitimate if the extra text continues the VERSION ("." + digit, e.g.
  // mimo.v2 → mimo.v2.5...). If the extra text is a variant/tier suffix
  // ("." + non-digit, e.g. mimo.v2.5.pro from "mimo-v2.5-pro"), the user asked
  // for the base model that simply isn't in the catalog — do NOT silently snap
  // them to the -pro/-flash tier (and a different price tier). Let resolution
  // fall through to null so the caller reports no-match instead. (#3368)
  const targetEndsInVersion=/\d$/.test(target);
  const partial=opts.find(o=>{
    const no=norm(o);
    if(!no.startsWith(prefixTarget)) return false;
    if(targetEndsInVersion && no!==target){
      const rest=no.slice(target.length);
      // reject "." + non-digit (variant/tier suffix); allow "" or "." + digit (version continuation)
      if(rest && !/^\.\d/.test(rest)) return false;
    }
    return true;
  });
  return partial||null;
}

// Set the model picker to the best match for modelId.
// Returns the resolved value that was actually set, or null if nothing matched.
function _refreshOpenModelDropdown(){
  const dd=$('composerModelDropdown');
  if(dd&&dd.classList&&dd.classList.contains('open')&&typeof renderModelDropdown==='function'){
    renderModelDropdown();
    if(typeof _positionModelDropdown==='function') _positionModelDropdown();
  }
  const sdd=$('settingsModelDropdown');
  if(sdd&&sdd.classList&&sdd.classList.contains('open')&&typeof renderModelDropdown==='function'){
    // Re-rendering the OPEN settings picker (e.g. when a late live-model fetch
    // resolves) must not re-grab search focus. Autofocus is off inside
    // renderModelDropdown for every caller, so this path inherits the rule and
    // the old per-call coarse-pointer gate is gone.
    renderModelDropdown({
      dropdownId:'settingsModelDropdown',
      selectId:'settingsModel',
      forceOpenKey:'settingsModel',
      closeDropdown:closeSettingsModelDropdown,
      selectModel:selectSettingsModelFromDropdown,
      scopeNoteText:t('settings_desc_model')||'Used for new conversations. Existing conversations keep their selected model.',
    });
  }
}
function _applyModelToDropdown(modelId, sel, preferredProviderId, opts){
  if(!modelId||!sel) return null;
  const isRichPickerSelect=sel.id==='modelSelect'||sel.id==='settingsModel';
  const currentState=(isRichPickerSelect&&typeof _modelStateForSelect==='function')
    ? _modelStateForSelect(sel, sel.value)
    : null;
  const resolved=_findModelInDropdown(modelId,sel,preferredProviderId);
  if(resolved){
    sel.value=resolved;
    const preferredProvider=String(preferredProviderId||'').trim().toLowerCase();
    if(preferredProvider&&sel.options){
      // Assigning select.value picks the first duplicate value. Restore the
      // provider-specific option that the caller matched (#6131).
      const preferredOption=Array.from(sel.options).find(o=>
        String(o.value||'')===String(resolved)
        && String(_getOptionProviderId(o)||'').trim().toLowerCase()===preferredProvider
      );
      if(preferredOption) preferredOption.selected=true;
    }
    if(isRichPickerSelect){
      const resolvedState=typeof _modelStateForSelect==='function'
        ? _modelStateForSelect(sel, resolved)
        : {model:resolved,model_provider:preferredProviderId||null};
      const pickerChanged= !!(opts&&opts.forceRefresh) || !currentState
        || String(currentState.model||'')!==String(resolvedState.model||'')
        || String(currentState.model_provider||'')!==String(resolvedState.model_provider||'');
      if(sel.id==='modelSelect'&&typeof syncModelChip==='function') syncModelChip();
      if(sel.id==='settingsModel'&&typeof syncSettingsModelChip==='function') syncSettingsModelChip();
      if(pickerChanged) _refreshOpenModelDropdown();
    }
    return resolved;
  }
  return null;
}
function _ensureModelOptionInDropdown(modelId, sel, preferredProviderId){
  if(!modelId||!sel) return null;
  if(typeof _deduplicateModelPickerOptions==='function') _deduplicateModelPickerOptions(sel,sel.value);
  const requestedProvider=String(preferredProviderId||_providerFromModelValue(modelId)||'').trim();
  const applied=_applyModelToDropdown(modelId,sel,requestedProvider||null);
  if(applied){
    const appliedState=typeof _modelStateForSelect==='function'
      ?_modelStateForSelect(sel,applied)
      :{model:applied,model_provider:null};
    if(!requestedProvider||String(appliedState&&appliedState.model_provider||'').toLowerCase()===requestedProvider.toLowerCase()) return applied;
  }
  if(requestedProvider.toLowerCase()==='openrouter'&&typeof _readModelOverflowData==='function'&&sel.querySelectorAll){
    const prefix=`@${requestedProvider}:`;
    const routeKey=value=>{
      let id=String(value||'');
      if(id.toLowerCase().startsWith(prefix.toLowerCase())) id=id.slice(prefix.length);
      return id.toLowerCase();
    };
    const target=routeKey(modelId);
    for(const group of Array.from(sel.querySelectorAll('optgroup'))){
      if(String(group.dataset&&group.dataset.provider||'').toLowerCase()!==requestedProvider.toLowerCase()) continue;
      const extra=_readModelOverflowData(group);
      const matches=extra.map((item,index)=>({item,index})).filter(entry=>routeKey(entry.item.id)===target);
      const match=matches.find(entry=>String(entry.item.id)===String(modelId))||(matches.length===1?matches[0]:null);
      if(!match) continue;
      const opt=document.createElement('option');
      opt.value=match.item.id;
      opt.textContent=match.item.label||(typeof getModelLabel==='function'?getModelLabel(opt.value):opt.value);
      if(String(opt.value).toLowerCase().startsWith(prefix.toLowerCase())){
        opt.dataset.model=String(opt.value).slice(prefix.length);
        opt.dataset.provider=requestedProvider;
      }
      // A restored overflow row is still an overflow ("extra") row: #7528 sorts a built-in group's curated rows
      // first and natural-sorts extras after them, so an untagged restore would jump ahead of its siblings.
      opt.dataset.extra='1';
      group.appendChild(opt);
      group.dataset.extraModels=JSON.stringify(extra.filter((_,index)=>index!==match.index));
      const restored=_applyModelToDropdown(modelId,sel,requestedProvider);
      if(restored){
        const state=_modelStateForSelect(sel,restored);
        if(String(state&&state.model_provider||'').toLowerCase()===requestedProvider.toLowerCase()) return restored;
      }
      break;
    }
  }
  const explicitPrefix=requestedProvider?`@${requestedProvider}:`:'';
  const rawModel=String(modelId||'');
  const bareModel=explicitPrefix&&rawModel.toLowerCase().startsWith(explicitPrefix.toLowerCase())
    ?rawModel.slice(explicitPrefix.length)
    :rawModel;
  const value=requestedProvider?`${explicitPrefix}${bareModel}`:rawModel;
  const opt=document.createElement('option');
  opt.value=value;
  opt.textContent=typeof getModelLabel==='function'?getModelLabel(modelId):modelId;
  opt.dataset.custom='1';
  const badge=(window._configuredModelBadges||{})[value];
  const rawBadge=(window._configuredModelBadges||{})[rawModel];
  if(badge&&badge.provider) opt.dataset.provider=badge.provider;
  if(rawBadge&&rawBadge.provider) opt.dataset.provider=rawBadge.provider;
  if(requestedProvider) opt.dataset.model=bareModel;
  const provider=requestedProvider||(badge&&badge.provider)||(rawBadge&&rawBadge.provider)||_providerFromModelValue(value)||'';
  if(provider) opt.dataset.provider=provider;
  sel.appendChild(opt);
  sel.value=value;
  if(sel.id==='modelSelect'){
    if(typeof syncModelChip==='function') syncModelChip();
    _refreshOpenModelDropdown();
  }
  if(sel.id==='settingsModel'){
    if(typeof syncSettingsModelChip==='function') syncSettingsModelChip();
    _refreshOpenModelDropdown();
  }
  return value;
}
function _modelStateFromAppliedDropdown(sel, modelValue){
  const state=(typeof _modelStateForSelect==='function')
    ? _modelStateForSelect(sel,modelValue)
    : {model:modelValue,model_provider:null};
  return {model:state.model||modelValue,model_provider:state.model_provider||null};
}
function _persistSessionModelCorrection(model, provider, opts){
  if(!S.session) return;
  const request=fetch(new URL('api/session/update',document.baseURI||location.href).href,{
    method:'POST',credentials:'include',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({session_id:S.session.id||S.session.session_id,model:model,model_provider:provider||null})
  });
  return opts&&opts.propagateErrors ? request : request.catch(()=>{});
}
let _modelDropdownRequestSeq=0;
let _modelCatalogFallbackRetried=false;

function _applySessionModelFallback(sel){
  if(!sel) return null;
  const configuredDefault=String(window._defaultModel||'').trim();
  if(configuredDefault){
    const appliedDefault=_applyModelToDropdown(configuredDefault,sel,window._activeProvider||null);
    if(appliedDefault) return _modelStateFromAppliedDropdown(sel,appliedDefault);
  }
  const first=sel.querySelector('optgroup > option, option');
  if(first){
    sel.value=first.value;
    if(sel.id==='modelSelect'){
      if(typeof syncModelChip==='function') syncModelChip();
      _refreshOpenModelDropdown();
    }
    return _modelStateFromAppliedDropdown(sel,first.value);
  }
  return null;
}

async function populateModelDropdown(opts={}){
  const sel=$('modelSelect');
  if(!sel) return;
  // `_activeProvider` is refreshed from the /api/models response below.
  if(typeof _modelDropdownRequestSeq!=='number') _modelDropdownRequestSeq=0;
  if(typeof _modelCatalogFallbackRetried!=='boolean') _modelCatalogFallbackRetried=false;
  const requestSeq=++_modelDropdownRequestSeq;
  try{
    const modelsUrl=new URL('api/models',document.baseURI||location.href);
    const requestedFreshness=opts&&opts.freshness?String(opts.freshness):'';
    if(opts&&opts.freshness) modelsUrl.searchParams.set('freshness',opts.freshness);
    const _modelsRes=await fetch(modelsUrl.href,{credentials:'include'});
    if(requestSeq!==_modelDropdownRequestSeq) return;
    const customRedirectIfUnauth=opts&&typeof opts.redirectIfUnauth==='function'?opts.redirectIfUnauth:null;
    if(customRedirectIfUnauth){
      if(customRedirectIfUnauth(_modelsRes)) return;
    }else if(_redirectIfUnauth(_modelsRes)) return;
    // `_activeProvider` is populated from the /api/models payload below.
    const data=await _modelsRes.json();
    if(requestSeq!==_modelDropdownRequestSeq) return;
    window._activeProvider=data.active_provider||null;
    window._defaultModel=data.default_model||null;
    window._configuredModelBadges=data.configured_model_badges||{};
    window._modelEndpointErrors={};
    const _sortModelEntries=(items,providerId)=>{
      const values=Array.from(items||[]);
      if(typeof _sortModelPickerEntries==='function') return _sortModelPickerEntries(values,providerId);
      // Minimal self-contained fallback for bare single-function eval harnesses
      // (test_4737) that lack module-level picker helpers: never reference them
      // here, and keep the body short so contract-sniffing tests that window
      // the first chars of populateModelDropdown still see extra_models (#1567).
      // The fallback must stay locale-INDEPENDENT: no `localeCompare(numeric:true)`,
      // because the browser collation would tokenize digits under the host
      // locale and can disagree with the Python ``_natural_model_id_key``
      // backend (review blocker 3, 2026-09-19). When the contract function
      // is in scope, delegate to it; otherwise do a deterministic ASCII-aware
      // [0-9] run split that matches the shared contract tokenization.
      const _compare=(a,b)=>{
        if(typeof _modelPickerCompareContract==='function'){
          return _modelPickerCompareContract(String(a||''),String(b||''));
        }
        const _runs=(s)=>String(s||'').toLowerCase().match(/[0-9]+|[^0-9]+/g)||[];
        const _cmpRuns=(x,y)=>{
          const _xd=/^[0-9]+$/.test(x), _yd=/^[0-9]+$/.test(y);
          if(_xd&&_yd){
            const _xc=(x.replace(/^0+/,'')||'0'), _yc=(y.replace(/^0+/,'')||'0');
            if(_xc.length!==_yc.length) return _xc.length<_yc.length?-1:1;
            if(_xc!==_yc) return _xc<_yc?-1:1;
            if(x!==y) return x<y?-1:1;
            return 0;
          }
          if(!_xd&&!_yd){
            if(x<y) return -1; if(x>y) return 1; return 0;
          }
          return _xd?-1:1;
        };
        const _ra=_runs(a), _rb=_runs(b);
        const _common=Math.min(_ra.length,_rb.length);
        for(let _i=0;_i<_common;_i++){
          const _c=_cmpRuns(_ra[_i],_rb[_i]);
          if(_c!==0) return _c;
        }
        if(_ra.length!==_rb.length) return _ra.length<_rb.length?-1:1;
        return 0;
      };
      return values.sort((a,b)=>{
        const _aid=String(a&&a.id!=null?a.id:a||''), _bid=String(b&&b.id!=null?b.id:b||'');
        return _compare(_aid,_bid);
      });
    };
    // Keep g.extra_models label hydration in this function for /model and tail selections.

    const _synthGroupsFromConfigured=()=>{
      const badgeMap=window._configuredModelBadges||{};
      const grouped=new Map();
      const addModel=(providerId,modelId)=>{
        const pid=String(providerId||'configured').trim()||'configured';
        const mid=String(modelId||'').trim();
        if(!mid) return;
        if(!grouped.has(pid)) grouped.set(pid,[]);
        const arr=grouped.get(pid);
        if(arr.some(m=>m.id===mid)) return;
        arr.push({id:mid,label:getModelLabel(mid)});
      };

      for(const [modelId,badge] of Object.entries(badgeMap)){
        const mid=String(modelId||'').trim();
        // Prefer canonical IDs only; skip derived aliases such as
        // @provider:model and provider/model to avoid noisy duplicates.
        if(!mid||mid.startsWith('@')||mid.includes('/')) continue;
        const provider=(badge&&badge.provider)||'configured';
        addModel(provider,mid);
      }

      if(grouped.size===0&&data&&data.default_model){
        addModel(data.active_provider||'configured',data.default_model);
      }

      const groups=[];
      for(const [providerId,models] of grouped.entries()){
        const display=(String(providerId).startsWith('custom:')
          ? String(providerId).slice('custom:'.length)
          : String(providerId))||'Configured';
        groups.push({provider:display,provider_id:providerId,models});
      }
      return groups;
    };

    const usedConfiguredFallback=!(Array.isArray(data.groups)&&data.groups.length);
    const groups=usedConfiguredFallback
      ? _synthGroupsFromConfigured()
      : data.groups;
    const willRetry=usedConfiguredFallback && requestedFreshness!=='session_visit' && !_modelCatalogFallbackRetried;

    if(!groups.length){
      if(willRetry){
        _modelCatalogFallbackRetried=true;
        populateModelDropdown({...opts,freshness:'session_visit'}).catch(()=>{});
      }
      return; // no server groups and no configured fallback
    }
    const previousSelection=_captureModelDropdownSelection(sel);
    // Clear existing options
    sel.innerHTML='';
    _dynamicModelLabels={};
    for(const g of groups){
      const og=document.createElement('optgroup');
      og.label=g.provider;
      if(g.provider_id) og.dataset.provider=g.provider_id;
      if(g.models_endpoint_error){
        const errorKey=g.provider_id||g.provider||'';
        og.dataset.modelsEndpointError=JSON.stringify(g.models_endpoint_error);
        if(errorKey) window._modelEndpointErrors[errorKey]=g.models_endpoint_error;
      }
      // #7528 owner option B: only custom/aggregator groups are re-sorted;
      // built-in groups keep the curated catalog order the API shipped.
      const _gPid=String(g.provider_id||'').trim().toLowerCase();
      const _gModels=Array.isArray(g.models)?g.models:[];
      for(const m of ((_gPid==='custom'||_gPid.startsWith('custom:'))?_sortModelEntries(_gModels,g.provider_id):_gModels)){
        const opt=document.createElement('option');
        opt.value=m.id;
        opt.textContent=m.label;
        if(m && (m.supports_fast_tier === true || String(m.supports_fast_tier).toLowerCase()==='true')){
          opt.dataset.fast='1';
        }else if(m && (m.supports_fast_tier === false || String(m.supports_fast_tier).toLowerCase()==='false')){
          opt.dataset.fast='0';
        }
        og.appendChild(opt);
        _dynamicModelLabels[m.id]=m.label||m.id;
      }
      // Hydrate the label map from extra_models too (the catalog tail that
      // doesn't render as <option> entries when the picker is capped — see
      // _build_nous_featured_set in api/config.py for the rationale). This
      // keeps a model selected from the slash-command autocomplete or a
      // persisted-localStorage value renderable with its proper label
      // instead of falling back to the bare ID. #1567.
      if(Array.isArray(g.extra_models)){
        try{ og.dataset.extraModels=JSON.stringify(g.extra_models); }catch(_e){ og.dataset.extraModels='[]'; }
        for(const m of g.extra_models){
          if(m && m.id) _dynamicModelLabels[m.id]=m.label||m.id;
        }
      }
      sel.appendChild(og);
    }
    if(typeof _deduplicateModelPickerOptions==='function'){
      _deduplicateModelPickerOptions(sel,previousSelection&&previousSelection.model||'');
    }
    _reconcileModelDropdownSelection(sel,data,previousSelection,opts);
    if(typeof syncModelChip==='function') syncModelChip();
    const dd=$('composerModelDropdown');
    if(dd&&dd.classList.contains('open')&&typeof renderModelDropdown==='function'){
      renderModelDropdown();
      _positionModelDropdown();
    }
    // Kick off a background live-model fetch for the active provider.
    // This runs after the static list is already shown (no blocking flicker).
    if(data.active_provider && !willRetry) _fetchLiveModels(data.active_provider, sel, requestSeq);
    if(willRetry){
      _modelCatalogFallbackRetried=true;
      populateModelDropdown({...opts,freshness:'session_visit'}).catch(()=>{});
    }
  }catch(e){
    if(requestSeq!==_modelDropdownRequestSeq) return;
    // API unavailable -- keep the hardcoded HTML options as fallback
    console.warn('Failed to load models from server:',e.message);
    if(typeof syncModelChip==='function') syncModelChip();
  }
}

// Cache so we don't re-fetch on every page load
const _liveModelCache={};
// Tracks providers for which a live-model fetch is in flight.
// Used by syncTopbar() to defer model corrections until the fetch completes,
// preventing premature fallback to the first static model (#1169).
const _liveModelFetchPending=new Set();

function _addLiveModelsToSelect(provider, models, sel){
  if(!provider||!models||!models.length||!sel) return 0;
  const currentVal=sel.value;
  let providerGroup=null;
  for(const og of sel.querySelectorAll('optgroup')){
    if(og.dataset.provider&&og.dataset.provider===provider){
      providerGroup=og; break;
    }
    if(og.label&&og.label.toLowerCase().includes(provider.toLowerCase())){
      providerGroup=og; break;
    }
  }
  if(!providerGroup){
    providerGroup=document.createElement('optgroup');
    providerGroup.label=provider.charAt(0).toUpperCase()+provider.slice(1)+' (live)';
    providerGroup.dataset.provider=provider;
    sel.appendChild(providerGroup);
  }else if(!providerGroup.dataset.provider){
    providerGroup.dataset.provider=provider;
  }
  const existingIds=new Set([...sel.options].map(o=>o.value));
  const _ap=(window._activeProvider||'').toLowerCase();
  const _providerLower=String(provider||'').toLowerCase();
  const _isNamedCustomActiveProvider=_ap.startsWith('custom:');
  const _isPortalFetch=_ap && _ap!=='openrouter' && _ap!=='custom' && _ap!=='openai-codex' && (_providerLower===_ap||_isNamedCustomActiveProvider&&_providerLower===_ap);
  // Keep existingNorm.has( within the #907 source slice.
  const optionIdentity=_modelPickerOptionIdentity;
  const existingNorm=new Set([...sel.options].map(o=>optionIdentity(o.value,_getOptionProviderId(o))));
  let added=0;
  for(const m of models){
    let mid=m.id;
    if(_isPortalFetch && !mid.startsWith('@')){
      mid=`@${provider}:${mid}`;
    }
    if(existingIds.has(mid)) continue;
    const identity=optionIdentity(mid,provider);
    let twin=null;
    if(existingNorm.has(identity)){
      const sameGroup=Array.from(providerGroup.children||[]).find(o=>optionIdentity(o.value,_getOptionProviderId(o))===identity);
      if(sameGroup){
        const incomingRoutable=String(mid).startsWith('@');
        const existingRoutable=String(sameGroup.value||'').startsWith('@');
        if(!(!existingRoutable&&incomingRoutable)) continue; // let proxy replace catalog twin
        twin=sameGroup;
      }
    }
    const opt=document.createElement('option');
    opt.value=mid;
    opt.textContent=m.label||m.id;
    opt.title='Live model — fetched from provider';
    opt.dataset.provider=provider;
    if(m && (m.supports_fast_tier === true || String(m.supports_fast_tier).toLowerCase()==='true')){
      opt.dataset.fast='1';
    }else if(m && (m.supports_fast_tier === false || String(m.supports_fast_tier).toLowerCase()==='false')){
      opt.dataset.fast='0';
    }
    if(twin){
      // A routed replacement for a catalog twin takes the twin's place and its
      // curated/extra status (#7528 option B): dedup then drops the bare twin,
      // so a built-in group keeps its curated order instead of the replacement
      // being sorted into the extras block.
      if(twin.dataset&&twin.dataset.extra) opt.dataset.extra='1';
      providerGroup.insertBefore(opt,twin);
    }else{
      // Not part of the group's curated `models` list: _sortModelPickerOptions
      // sorts these after the catalog rows of a built-in group (#7528 option B).
      opt.dataset.extra='1';
      providerGroup.appendChild(opt);
    }
    existingIds.add(mid);
    existingNorm.add(identity);
    _dynamicModelLabels[mid]=m.label||m.id;
    added++;
  }
  if(typeof _deduplicateModelPickerOptions==='function') _deduplicateModelPickerOptions(sel,currentVal);
  if(typeof _sortModelPickerOptions==='function') _sortModelPickerOptions(providerGroup);
  const currentState=(currentVal&&typeof _modelStateForSelect==='function')
    ? _modelStateForSelect(sel, currentVal)
    : {model:currentVal||'', model_provider:(S.session&&S.session.model_provider)||null};
  const currentProvider=currentState&&currentState.model_provider||null;
  if(added>0 && currentVal) _applyModelToDropdown(currentVal, sel, currentProvider, {forceRefresh:true});
  // After live models are added, re-apply the session's model in case it was
  // absent from the static list and syncTopbar() fired before the live fetch
  // completed (#1169). This ensures the session model wins over any premature
  // fallback that may have set sel.value to the first available option.
  if(S.session && S.session.model && sel.id==='modelSelect'){
    const sessionProvider=S.session.model_provider||null;
    const sessionAlreadyRefreshed=added>0 && currentVal
      && String((currentState&&currentState.model)||'')===String(S.session.model||'')
      && String((currentState&&currentState.model_provider)||'')===String(sessionProvider||'');
    const reapplied=_applyModelToDropdown(S.session.model, sel, sessionProvider, {forceRefresh:added>0&&!sessionAlreadyRefreshed});
    if(reapplied && typeof syncModelChip==='function') syncModelChip();
  }
  return added;
}

async function _fetchLiveModels(provider, sel, requestSeq=null){
  if(!provider||!sel) return;
  if(requestSeq!==null&&requestSeq!==_modelDropdownRequestSeq) return;
  // Already fetched — apply cached models to this select element (#872)
  if(_liveModelCache[provider]){
    if(requestSeq!==null&&requestSeq!==_modelDropdownRequestSeq) return;
    const added=_addLiveModelsToSelect(provider,_liveModelCache[provider],sel);
    if(added>0 && typeof syncModelChip==='function') syncModelChip();
    return;
  }
  _liveModelFetchPending.add(provider);
  try{
    const url=new URL('api/models/live',document.baseURI||location.href);
    url.searchParams.set('provider',provider);
    const _liveRes=await fetch(url.href,{credentials:'include'});
    if(requestSeq!==null&&requestSeq!==_modelDropdownRequestSeq) return;
    if(_redirectIfUnauth(_liveRes)) return;
    const data=await _liveRes.json();
    if(requestSeq!==null&&requestSeq!==_modelDropdownRequestSeq) return;
    if(!data.models||!data.models.length) return;
    _liveModelCache[provider]=data.models;
    if(requestSeq!==null&&requestSeq!==_modelDropdownRequestSeq) return;
    const added=_addLiveModelsToSelect(provider,data.models,sel);
    if(added>0){
      if(typeof syncModelChip==='function') syncModelChip();
      console.debug('[hermes] Live models loaded for',provider+':',added,'new models added');
    }
  }catch(e){
    console.debug('[hermes] Live model fetch failed for',provider,e.message);
  }finally{
    _liveModelFetchPending.delete(provider);
  }
}

/**
 * Check if the given model ID belongs to a different provider than the one
 * currently configured in Hermes. Returns a warning string if mismatched,
 * or null if the selection looks compatible.
 *
 * Provider detection is intentionally loose — we compare the model's slash
 * prefix (e.g. "openai/" from "openai/gpt-4o") against the active provider
 * name. Custom/local endpoints report active_provider='custom', a named
 * custom provider such as 'custom:zenmux', or the base_url hostname; skip the
 * check for those values to avoid false positives.
 */
function _checkProviderMismatch(modelId){
  const ap=(window._activeProvider||'').toLowerCase();
  if(_providerSkipsModelMismatchWarning(ap)) return null; // can't reliably check
  // @provider: prefixed IDs came from that provider's live model list — no mismatch possible
  if(modelId.startsWith('@')) return null;
  const slash=modelId.indexOf('/');
  if(slash<0) return null; // bare model name, no provider prefix
  const modelProvider=modelId.substring(0,slash).toLowerCase();
  // Normalise common aliases
  const aliases={'claude':'anthropic','gpt':'openai','gemini':'google'};
  const norm=p=>aliases[p]||p;
  if(norm(modelProvider)!==norm(ap)){
    return (window.t?window.t('provider_mismatch_warning',modelId,ap):
      `"${modelId}" may not work with your configured provider (${ap}). Send anyway or run \`hermes model\` to switch.`);
  }
  return null;
}

function _selectedModelOption(){
  const sel=$('modelSelect');
  if(!sel) return null;
  return sel.options[sel.selectedIndex]||null;
}

function _normalizeConfiguredModelKey(modelId){
  let s=String(modelId||'').trim().toLowerCase();
  let strippedAtProvider=false;
  // Strip @provider: prefix (e.g., @custom:jingdong:GLM-5 -> jingdong:GLM-5).
  // Defensive: trailing-colon / trailing-slash falls back to the original key
  // so malformed configs don't collapse distinct ids to '' (matches backend _norm_model_id).
  if(s.startsWith('@')&&s.includes(':')){const ci=s.indexOf(':',1);const cand=s.slice(ci+1);strippedAtProvider=!!cand;s=cand||s;}
  // Skip slash-based stripping for URI-scheme IDs (e.g. gpt://folder/model)
  // whose slashes are path separators, not provider delimiters (#3429).
  const _hasScheme=/^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if(!_hasScheme){
    // Strip provider-qualified prefixes that contain colons before the first
    // slash (e.g. 'custom:llm-proxy/model' → 'model').  Without this, badge-
    // key variants like 'custom:llm-proxy/opencode_go/deepseek-v4-pro' and the
    // bare 'opencode_go/deepseek-v4-pro' produce different normalized keys and
    // aren't deduped in the configured section (#3360).
    if(!strippedAtProvider&&s.includes('/')&&s.indexOf(':')!==-1&&s.indexOf(':')<s.indexOf('/')){
      s=s.slice(s.indexOf('/')+1)||s;
    }
    // Strip only the first slash-segment (provider prefix), preserving any
    // remaining vendor hierarchy. Using split('/').pop() here previously
    // discarded ALL segments except the last, collapsing distinct multi-slash
    // IDs like 'vendor_a/deepseek-v4-pro' and 'vendor_b/deepseek/deepseek-v4-pro'
    // to the same key, causing badge misattribution and configured-entry
    // suppression (#3360).
    if(s.includes('/')) s=s.replace(/^[^/]+\//, '')||s;
  }
  return s.replace(/-/g,'.');
}

// The one identity the configured badge lookup, the configured-row dedup and
// the Configured section key share, so they cannot disagree (#8756).
function _configuredModelIdentity(modelId,providerId){
  const provider=String(providerId||'').trim().toLowerCase();
  // Callers pass the provider owning the row or badge. With none, nothing
  // marks a leading segment as routing syntax: keep the legacy key.
  if(!provider) return _normalizeConfiguredModelKey(modelId);
  let s=String(modelId||'').trim().toLowerCase();
  // Strip only this provider's routing wrappers. Live enrichment composes
  // them (`@openai:` + `openai/gpt-x`), so peel `@provider:` and then
  // `provider/`. Any other leading segment is a vendor namespace and stays
  // part of the identity (#8725).
  const atPrefix=`@${provider}:`;
  const slashPrefix=`${provider}/`;
  if(s.startsWith(atPrefix)) s=s.slice(atPrefix.length)||s;
  if(s.startsWith(slashPrefix)) s=s.slice(slashPrefix.length)||s;
  return s.replace(/-/g,'.');
}

function _isEquivalentConfiguredModelEntry(modelId,badge,entries){
  const normalized=_normalizeConfiguredModelKey(modelId);
  const provider=String(badge&&badge.provider||'').toLowerCase();
  // A row synthesized from an ungrouped top-level OPTION (temporary/custom
  // entries added by _ensureModelOptionInDropdown) is stored with providerId:''
  // even when the option carries provider identity, so that row's provider
  // authority has to fall back to its badge provider (same fallback already
  // used by _modelProviderForSelectedBadge below). Without it neither the
  // same-normalized fast path nor the routed spellings can see the row as
  // belonging to that provider (#7290).
  const _entryProvider=(entry)=>String(
    (entry&&entry.providerId)||(entry&&entry.badge&&entry.badge.provider)||''
  ).toLowerCase();
  const matchingEntries=(entries||[]).filter(existing=>
    _normalizeConfiguredModelKey(existing.value)===normalized
  );
  if(matchingEntries.some(existing=>{
    const entryProvider=_entryProvider(existing);
    return !provider||!entryProvider||entryProvider===provider;
  })) return true;
  // @provider:model is an equivalent routing spelling only when an existing
  // picker row belongs to that same provider. This supports named custom
  // providers (@custom:name:model) without collapsing matching model IDs from
  // different providers.
  const rawId=String(modelId||'');
  // `<provider>/<model>` is another routing spelling of `<model>`, so its badge
  // key must not become a second picker row. configured_model_badges holds every
  // spelling of a configured model and renderModelDropdown() synthesises a row
  // for each key this predicate does not recognise. The provider-qualified
  // spelling was missed because _normalizeConfiguredModelKey() strips only one
  // leading slash segment (#3360 keeps `vendor_a/x` and `vendor_b/y/x` distinct),
  // so `acme/example-model` and `custom/acme/example-model` normalise to
  // different keys and the picker lists one model twice.
  // Match it the way the `@provider:` rule below does: the badge declares a
  // provider, the key starts with that provider's `<provider>/` prefix, and an
  // existing row from the same provider normalises equal to the remainder. Two
  // different models never satisfy the last clause, so this can only drop a
  // duplicate of a row the catalog already produced.
  const slashPrefix=provider?`${provider}/`:'';
  if(slashPrefix&&rawId.toLowerCase().startsWith(slashPrefix)){
    const slashRoutedId=rawId.slice(slashPrefix.length);
    if(slashRoutedId&&(entries||[]).some(entry=>
      _entryProvider(entry)===provider
      &&_normalizeConfiguredModelKey(entry.value)===_normalizeConfiguredModelKey(slashRoutedId)
    )) return true;
  }
  const prefix=provider?`@${provider}:`:'';
  if(!prefix||!rawId.toLowerCase().startsWith(prefix)) return false;
  const routedId=rawId.slice(prefix.length);
  return (entries||[]).some(entry=>
    _entryProvider(entry)===provider
    &&_normalizeConfiguredModelKey(entry.value)===_normalizeConfiguredModelKey(routedId)
  );
}

function _getConfiguredModelBadge(modelId,badgeMap,providerId){
  const map=badgeMap||window._configuredModelBadges||{};
  if(!modelId||!map) return null;
  const provider=String(providerId||'').toLowerCase();
  const exact=map[modelId];
  if(exact && (!provider || !exact.provider || String(exact.provider).toLowerCase()===provider)) return exact;
  const matches=[];
  for(const [candidate,badge] of Object.entries(map)){
    const badgeProvider=String(badge&&badge.provider||'').toLowerCase();
    if(provider&&badgeProvider&&badgeProvider!==provider) continue;
    // Strip the same provider wrapper from both sides. A typed custom id such
    // as 'openai/gpt-4o' reaches here with no row provider, so the badge's
    // provider decides which wrapper is routing syntax.
    const identityProvider=provider||badgeProvider;
    if(_configuredModelIdentity(candidate,identityProvider)===_configuredModelIdentity(modelId,identityProvider)) matches.push(badge);
  }
  if(!matches.length) return null;
  if(provider){
    const providerMatch=matches.find(badge=>String(badge&&badge.provider||'').toLowerCase()===provider);
    if(providerMatch) return providerMatch;
    return matches.length===1 ? matches[0] : null;
  }
  return matches[0];
}

function _compactComposerModelChipLabel(modelId,labelText){
  const id=String(modelId||'').trim();
  const raw=String(labelText||'').trim();
  if(!raw) return getModelLabel(id);
  const idLower=id.toLowerCase();
  const rawLower=raw.toLowerCase();
  const slash=id.indexOf('/');
  if(slash>0){
    const provider=id.slice(0,slash).toLowerCase();
    if(rawLower.startsWith(provider+'/')){
      return raw.slice(provider.length+1).trim();
    }
  }
  if(id&&rawLower===idLower&&raw.includes('/')){
    return raw.slice(raw.indexOf('/')+1).trim();
  }
  if(raw.includes('/') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)){
    const parts=raw.split('/').map(s=>s.trim()).filter(Boolean);
    if(parts.length>=2){
      const tail=parts[parts.length-1];
      const tailLower=tail.toLowerCase();
      if(idLower && (tailLower===idLower || idLower.endsWith('/'+tailLower))) return tail;
      if(parts.length===2){
        const leadLower=parts[0].toLowerCase();
        if(tailLower.startsWith(leadLower+'-')) return tail;
      }
    }
  }
  return raw;
}

function syncModelChip(){
  const sel=$('modelSelect');
  const chip=$('composerModelChip');
  const label=$('composerModelLabel');
  const mobileLabel=$('composerMobileModelLabel');
  const mobileAction=$('composerMobileModelAction');
  const dd=$('composerModelDropdown');
  if(!sel||!chip||!label) return;
  // Don't show a model label until boot has finished loading to prevent flash of wrong default
  if(!S._bootReady){
    label.textContent='';
    if(mobileLabel) mobileLabel.textContent='';
    chip.title='Conversation model';
    return;
  }
  const opt=_selectedModelOption();
  const text=opt?opt.textContent:getModelLabel(sel.value||'');
  const compactText=_compactComposerModelChipLabel(sel.value||'', text);
  const gatewayRouting=_latestGatewayRoutingForSession(S.session);
  const pickerState=(typeof _modelStateForSelect==='function')
    ? _modelStateForSelect(sel, sel.value)
    : { model: sel.value||'', model_provider: null };
  const pickerModel=pickerState.model||sel.value||'';
  const _bareRouteModel=(v)=>{
    const s=String(v||'').trim();
    const p=(typeof _providerFromModelValue==='function')?String(_providerFromModelValue(s)||''):'';
    const pre=p?`@${p}:`:'';
    return (pre&&s.toLowerCase().startsWith(pre.toLowerCase()))?s.slice(pre.length):s;
  };
  const _pickerProv=String(pickerState.model_provider||'').trim().toLowerCase();
  const _sessProv=String((S.session&&S.session.model_provider)||'').trim().toLowerCase();
  // Only an explicit picker pick (the user chose a model in this tab) can make
  // the session's served-model attribution stale. A dropdown that restored a
  // fallback option on its own is not a user choice, so keep the attribution.
  const _explicitPick=(S.session&&typeof _readExplicitPickerPick==='function')
    ? _readExplicitPickerPick(S.session.session_id)
    : null;
  const routeMatches=!S.session||!S.session.model||!_explicitPick||(
    _bareRouteModel(pickerModel).toLowerCase()===_bareRouteModel(S.session.model).toLowerCase()
    &&(!_pickerProv||!_sessProv||_pickerProv===_sessProv)
  );
  const activeRouting=routeMatches?gatewayRouting:null;
  const fallbackModel=(routeMatches&&S.session&&S.session.last_used_model)?S.session.last_used_model:(sel.value||'');
  const fallbackText=(routeMatches&&S.session&&S.session.last_used_model)
    ? _compactComposerModelChipLabel(S.session.last_used_model, getModelLabel(S.session.last_used_model))
    : compactText;
  const displayText=_formatGatewayModelLabel(fallbackModel,fallbackText,activeRouting)||fallbackText;
  label.textContent=displayText;
  if(mobileLabel) mobileLabel.textContent=displayText;
  chip.title=activeRouting?`${fallbackModel||'Conversation model'} ${_gatewayRoutingLabel(activeRouting)}`:(fallbackModel||'Conversation model');
  chip.classList.toggle('active',!!(dd&&dd.classList.contains('open')));
  if(mobileAction) mobileAction.classList.toggle('active',!!(dd&&dd.classList.contains('open')));
}

// Remembers where #composerModelDropdown lives in the composer-footer so the
// phone path can move it to <body> and put it back exactly. Captured lazily on
// the first reparent (see _positionModelDropdown phone branch).
let _modelDropdownHome=null;

// Return the model dropdown into its original .composer-footer slot and clear
// every inline style the phone path wrote, so the desktop CSS (position:absolute
// anchored on the relatively-positioned .composer-footer) fully governs again.
// Safe to call when the element never moved — it just no-ops the reinsert.
function _restoreModelDropdownHome(){
  const dd=document.getElementById('composerModelDropdown');
  if(!dd) return;
  dd.classList.remove('model-dropdown--floating');
  dd.style.left='';
  dd.style.top='';
  dd.style.bottom='';
  dd.style.width='';
  dd.style.maxWidth='';
  dd.style.maxHeight='';
  if(_modelDropdownHome&&_modelDropdownHome.parent&&dd.parentNode!==_modelDropdownHome.parent){
    const ref=_modelDropdownHome.nextSibling;
    if(ref&&ref.parentNode===_modelDropdownHome.parent){
      _modelDropdownHome.parent.insertBefore(dd,ref);
    }else{
      _modelDropdownHome.parent.appendChild(dd);
    }
  }
}

function _positionModelDropdown(){
  const dd=$('composerModelDropdown');
  const chip=$('composerModelChip');
  const mobileAction=$('composerMobileModelAction');
  const footer=document.querySelector('.composer-footer');
  if(!dd||!footer) return;
  const panel=$('composerMobileConfigPanel');
  const anchor=(panel&&panel.classList.contains('open')&&mobileAction&&mobileAction.offsetParent!==null)
    ?mobileAction:(chip&&chip.offsetParent?chip:mobileAction);
  if(!anchor) return;
  const isPhone=typeof window.matchMedia==='function'&&window.matchMedia('(max-width:640px)').matches;
  if(isPhone){
    // #6080: .composer-footer sets container-type:inline-size (and a
    // backdrop-filter under the Geist Contrast skin) — both establish a fixed
    // containing block, so a position:fixed dropdown left inside the footer
    // resolves against the FOOTER (bottom of screen) instead of the viewport
    // and lands below the fold. Reparent to <body> — exactly the working
    // #profileDropdown idiom — so position:fixed is viewport-relative on ALL
    // skins, then compute coordinates against the visual viewport.
    if(!_modelDropdownHome){
      _modelDropdownHome={parent:dd.parentNode,nextSibling:dd.nextSibling};
    }
    if(dd.parentNode!==document.body) document.body.appendChild(dd);
    dd.classList.add('model-dropdown--floating');
    const anchorRect=anchor.getBoundingClientRect();
    // Validated read (#8531): garbage fold-transition viewport geometry must
    // fall back to window dimensions. Inlined + self-contained for the
    // extracted-function Node harness (no boot.js in that scope).
    const vvRaw=window.visualViewport;
    const visualViewport=vvRaw
      &&Number.isFinite(Number(vvRaw.height))&&Number(vvRaw.height)>0&&Number(vvRaw.height)<=window.innerHeight*1.5
      &&Number.isFinite(Number(vvRaw.width))&&Number(vvRaw.width)>0&&Number(vvRaw.width)<=window.innerWidth*1.5
      ?{height:Number(vvRaw.height),width:Number(vvRaw.width),offsetTop:Math.max(0,Number(vvRaw.offsetTop)||0),offsetLeft:Math.max(0,Number(vvRaw.offsetLeft)||0)}
      :null;
    const viewportWidth=Math.max(1,Number(visualViewport&&visualViewport.width)||window.innerWidth||1);
    const viewportHeight=Math.max(1,Number(visualViewport&&visualViewport.height)||window.innerHeight||1);
    const viewportTop=Math.max(0,Number(visualViewport&&visualViewport.offsetTop)||0);
    const viewportBottom=viewportTop+viewportHeight;
    const margin=8;
    const gap=6;
    const viewportLeft=Math.max(0,Number(visualViewport&&visualViewport.offsetLeft)||0);
    const viewportRight=viewportLeft+viewportWidth;
    const titlebar=document.querySelector('.app-titlebar');
    const titlebarBottom=titlebar&&typeof titlebar.getBoundingClientRect==='function'
      ? Number(titlebar.getBoundingClientRect().bottom)||0
      : 0;
    const contentTop=Math.max(viewportTop+margin,titlebarBottom+margin);
    const menuWidth=Math.max(1,viewportWidth-margin*2);
    const left=Math.max(viewportLeft+margin,Math.min(anchorRect.left,viewportRight-menuWidth-margin));
    dd.style.left=`${left}px`;
    dd.style.width=`${menuWidth}px`;
    dd.style.maxWidth=`${menuWidth}px`;
    dd.style.bottom='auto';
    const menuHeight=Math.max(dd.scrollHeight,dd.offsetHeight);
    const aboveSpace=Math.max(0,anchorRect.top-contentTop-gap-margin);
    const belowSpace=Math.max(0,viewportBottom-anchorRect.bottom-gap-margin);
    const openAbove=aboveSpace>=Math.min(menuHeight,belowSpace)||aboveSpace>=belowSpace;
    const availableHeight=Math.max(1,openAbove?aboveSpace:belowSpace);
    dd.style.maxHeight=`${availableHeight}px`;
    const visibleHeight=Math.min(menuHeight||availableHeight,availableHeight);
    const top=openAbove
      ? anchorRect.top-gap-visibleHeight
      : anchorRect.bottom+gap;
    dd.style.top=`${Math.max(contentTop,Math.min(top,viewportBottom-margin-visibleHeight))}px`;
    return;
  }
  // Desktop (>640px): keep the current master behaviour — an absolutely
  // positioned .composer-footer child. Restore the element into the footer (in
  // case a prior phone open moved it to <body>) and clear the phone inline
  // styles so the desktop CSS anchor is byte-for-byte identical to master.
  _restoreModelDropdownHome();
  const anchorRect=anchor.getBoundingClientRect();
  const footerRect=footer.getBoundingClientRect();
  let left=anchorRect.left-footerRect.left;
  const maxLeft=Math.max(0, footer.clientWidth-dd.offsetWidth);
  left=Math.max(0, Math.min(left, maxLeft));
  dd.style.left=`${left}px`;
}

function _readModelOverflowData(group){
  if(!group||!group.dataset||!group.dataset.extraModels) return [];
  const _sortOverflowModels=(items)=>{
    const providerId=(group.dataset&&group.dataset.provider)||'';
    if(typeof _sortModelPickerEntries==='function') return _sortModelPickerEntries(items,providerId);
    return Array.from(items||[]).sort((a,b)=>_modelPickerCompareContract(String(a&&a.id||''),String(b&&b.id||'')));
  };
  try{
    const parsed=JSON.parse(group.dataset.extraModels);
    if(!Array.isArray(parsed)) return [];
    const models=parsed.filter(m=>m&&m.id);
    return _sortOverflowModels(models);
  }catch(_e){
    return [];
  }
}

function _appendOverflowOptionsToGroup(group, extraModels){
  if(!group||!Array.isArray(extraModels)||!extraModels.length) return 0;
  // The selected model may already have been injected into the <select> (e.g. a
  // hidden overflow model picked from search via _ensureModelOptionInDropdown).
  // Appending it again here would create a duplicate row once the group expands,
  // so reuse/move any existing option with the same value instead of re-creating it. (#3691)
  const parentSelect=(group.parentNode&&group.parentNode.tagName==='SELECT')?group.parentNode:null;
  const existingByValue=new Map();
  if(parentSelect){
    for(const opt of Array.from(parentSelect.querySelectorAll('option'))){
      if(opt&&typeof opt.value==='string') existingByValue.set(opt.value,opt);
    }
  }
  let appended=0;
  for(const m of extraModels){
    if(!m||!m.id) continue;
    const existing=existingByValue.get(m.id);
    if(existing){
      // Move the already-present option into this group rather than duplicating it.
      if(existing.parentNode!==group) group.appendChild(existing);
      if(existing.dataset) existing.dataset.extra='1';
      continue;
    }
    const opt=document.createElement('option');
    opt.value=m.id;
    opt.textContent=m.label||m.id;
    // Overflow rows come from `extra_models`, not the curated `models` list
    // (#7528 option B: sorted after a built-in group's catalog rows).
    if(opt.dataset) opt.dataset.extra='1';
    group.appendChild(opt);
    appended++;
  }
  if(group.dataset){
    group.dataset.extraModels='[]';
    group.dataset.overflowExpanded='1';
  }
  if(typeof _sortModelPickerOptions==='function') _sortModelPickerOptions(group);
  return appended;
}

function _mountSearchableModelSelect(opts={}){
  const root=opts.root;
  if(!root) return null;
  const choices=Array.isArray(opts.choices)
    ? opts.choices
      .map(choice=>choice&&choice.id?{id:String(choice.id),label:String(choice.label||choice.id)}:null)
      .filter(Boolean)
    : [];
  const selectedValue=String(opts.selectedValue||'');
  const onModelChange=typeof opts.onModelChange==='function' ? opts.onModelChange : ()=>{};
  const selectId=opts.selectId||'';
  const customInputId=opts.customInputId||'';
  const listedChoiceIds=new Set(choices.map(choice=>choice.id));
  const listedSelection=listedChoiceIds.has(selectedValue) ? selectedValue : '';
  const customSelection=listedSelection ? '' : selectedValue;
  let lastListedValue=listedSelection||(choices[0]?choices[0].id:'');
  root.innerHTML=
    `<div class="model-search-row">`+
      `<input class="model-search-input" type="text" placeholder="${esc(t('model_search_placeholder')||'Search models…')}" spellcheck="false" autocomplete="off">`+
      `<button class="model-search-clear" title="Clear search">${li('x',10)}</button>`+
    `</div>`+
    `<select ${selectId?`id="${esc(selectId)}"`:''}></select>`+
    `<div class="model-group model-custom-sep">${esc(t('model_custom_label')||'Custom model ID')}</div>`+
    `<div class="model-custom-row">`+
      `<input ${customInputId?`id="${esc(customInputId)}"`:''} class="model-custom-input" type="text" placeholder="${esc(t('model_custom_placeholder')||'e.g. openai/gpt-5.4')}" spellcheck="false" autocomplete="off">`+
      `<button class="model-custom-btn" title="Use this model">${li('plus',12)}</button>`+
    `</div>`;
  const searchInput=root.querySelector('.model-search-input');
  const clearButton=root.querySelector('.model-search-clear');
  const selectEl=selectId ? root.querySelector(`#${selectId}`) : root.querySelector('select');
  const customInput=customInputId ? root.querySelector(`#${customInputId}`) : root.querySelector('.model-custom-input');
  const customButton=root.querySelector('.model-custom-btn');
  if(!searchInput||!clearButton||!selectEl||!customInput||!customButton) return null;

  const noMatchesOption=document.createElement('option');
  noMatchesOption.value='';
  noMatchesOption.textContent=t('models_no_match');
  noMatchesOption.disabled=true;
  noMatchesOption.hidden=true;
  selectEl.appendChild(noMatchesOption);

  for(const choice of choices){
    const option=document.createElement('option');
    option.value=choice.id;
    option.textContent=choice.label;
    selectEl.appendChild(option);
  }
  if(listedSelection){
    selectEl.value=listedSelection;
  }else if(customSelection){
    selectEl.selectedIndex=-1;
  }else if(choices.length){
    selectEl.value=choices[0].id;
    onModelChange(lastListedValue);
  }
  customInput.value=customSelection;

  const applyFilter=()=>{
    const needle=(searchInput.value||'').trim().toLowerCase();
    let visibleCount=0;
    for(const option of Array.from(selectEl.options)){
      if(option===noMatchesOption) continue;
      const haystack=`${option.textContent||''} ${option.value||''}`.toLowerCase();
      const visible=!needle||haystack.includes(needle);
      option.hidden=!visible;
      if(visible) visibleCount++;
    }
    noMatchesOption.hidden=visibleCount!==0;
  };

  const applyCustomSelection=()=>{
    onModelChange((customInput.value||'').trim());
  };

  searchInput.addEventListener('input', applyFilter);
  clearButton.addEventListener('click', ()=>{
    searchInput.value='';
    applyFilter();
    searchInput.focus();
  });
  selectEl.addEventListener('change', ()=>{
    customInput.value='';
    lastListedValue=selectEl.value||lastListedValue;
    onModelChange(lastListedValue);
  });
  customInput.addEventListener('input', ()=>{
    const value=(customInput.value||'').trim();
    if(value){
      selectEl.selectedIndex=-1;
      onModelChange(value);
      return;
    }
    customInput.value='';
    if(lastListedValue){
      selectEl.value=lastListedValue;
      onModelChange(lastListedValue);
      return;
    }
    onModelChange('');
  });
  customInput.addEventListener('keydown', (event)=>{
    if(event.key!=='Enter') return;
    event.preventDefault();
    applyCustomSelection();
  });
  customButton.addEventListener('click', (event)=>{
    event.preventDefault();
    applyCustomSelection();
  });
  applyFilter();
  return {searchInput,selectEl,customInput,customButton};
}

// Which node owns keyboard focus when a model picker opens. ONE rule for both
// pickers: on a device with a keyboard in play (desktop, or a tablet with a real
// keyboard) focus the search input so the first character — and IME composition —
// lands there; on a touch-only device focus the container instead, so no software
// keyboard covers the list. boot.js owns the device detection (#3076); the typeof
// guard keeps this file self-contained for the node harness and any load order.
function _modelPickerPrefersSearchFocus(){
  try{
    if(typeof _isTouchOnlyDevice==='function') return !_isTouchOnlyDevice();
  }catch(_e){}
  return true;
}
function _modelPickerFocusTarget(dd){
  if(!dd) return null;
  if(_modelPickerPrefersSearchFocus()){
    const si=dd.querySelector('.model-search-input');
    if(si) return si;
  }
  return (typeof dd.focus==='function')?dd:null;
}
// Focus AFTER the dropdown is open and positioned: the phone path reparents the
// menu onto <body>, and a reparent detaches the focused node, while a
// display:none node ignores focus() outright. preventScroll keeps the scroll
// position the active-row logic just set.
function _focusModelPicker(dd){
  const target=_modelPickerFocusTarget(dd);
  if(!target) return;
  try{ target.focus({preventScroll:true}); }
  catch(_e){ try{ target.focus(); }catch(_e2){} }
}

function renderModelDropdown(){
  const opts=arguments[0]||{};
  const dd=$(opts.dropdownId||'composerModelDropdown');
  const sel=$(opts.selectId||'modelSelect');
  if(!dd||!sel) return;
  // Focusability + announced name for the focus target. A plain <div> is not
  // focusable, so focus() would silently do nothing and arrow-key navigation
  // would be dead — tabindex="-1" makes it programmatically focusable without
  // adding it to the tab order. `role="group"` + the picker's label give a screen
  // reader something to announce when the container takes focus (touch-only
  // devices, see _modelPickerFocusTarget); the search input announces itself.
  if(!dd.hasAttribute('tabindex')) dd.setAttribute('tabindex','-1');
  if(!dd.hasAttribute('role')) dd.setAttribute('role','group');
  const _pickerLabel=opts.label||'Model picker';
  if(!dd.hasAttribute('aria-label')) dd.setAttribute('aria-label',_pickerLabel);
  // Capture who held focus BEFORE this render tears the children down
  // (dd.innerHTML='' below). Without autofocus, a re-render triggered by a late
  // live-model fetch or a preferences refresh would silently drop a user who is
  // mid-word in the search box — the input node is replaced, so
  // document.activeElement is already <body> by the time _filterModels runs.
  const _focusBeforeRender=(typeof document!=='undefined')?document.activeElement:null;
  const _searchHadFocusBefore=!!(_focusBeforeRender
    &&_focusBeforeRender.classList
    &&_focusBeforeRender.classList.contains('model-search-input')
    &&typeof dd.contains==='function'&&dd.contains(_focusBeforeRender));
  const _ddHadFocusBefore=!!(_focusBeforeRender&&_focusBeforeRender===dd);
  if(typeof _deduplicateModelPickerOptions==='function') _deduplicateModelPickerOptions(sel,sel.value);
  // This picker is a CHOOSER, so opening it must never pop the software keyboard
  // on a touch-only device — the list would sit behind the IME. But a desktop
  // user (or a tablet with a real keyboard) SHOULD be able to type straight away,
  // IME included (#8530), so the OPEN paths focus the search box there, after the
  // dropdown is visible and positioned. That ordering is the fix for #8530: a
  // display:none node ignores focus(), which is why the old early `_si.focus()`
  // looked like a no-op. The decision lives in _modelPickerFocusTarget(); the
  // renderer itself never auto-focuses, it only preserves an existing focus
  // across re-renders (see _searchHadFocusBefore / _ddHadFocusBefore).
  const _autoFocusSearch=false;
  const selectFromDropdown=typeof opts.selectModel==='function'
    ? opts.selectModel
    : (value,provider)=>selectModelFromDropdown(value,provider);
  const closeDropdown=typeof opts.closeDropdown==='function'
    ? opts.closeDropdown
    : closeModelDropdown;
  // Group(s) that must render OPEN even though they aren't the selected group —
  // set when the user expands a group's overflow via "Show more" so a later full
  // re-render doesn't re-collapse it (_groupOpenState is rebuilt per render, so
  // this cross-render intent persists on a global). Resolved as a function-local
  // so renderModelDropdown stays self-contained when eval'd in isolation (the
  // #3691 node test driver evals the function body without module scope).
  const _forceOpenGroups=(()=>{
    const _g=(typeof window!=='undefined')?window:(typeof globalThis!=='undefined'?globalThis:{});
    const key=opts.forceOpenKey||'composer';
    if(!_g.__modelGroupForceOpenByPicker) _g.__modelGroupForceOpenByPicker={};
    if(!_g.__modelGroupForceOpenByPicker[key]) _g.__modelGroupForceOpenByPicker[key]=new Set();
    return _g.__modelGroupForceOpenByPicker[key];
  })();
  const _modelData=[];
  const _groupMeta=new Map();
  const _groupOrder=[];
  const _badgeMap=window._configuredModelBadges||{};
  const _sortPickerEntries=typeof _sortModelPickerEntries==='function'
    ? _sortModelPickerEntries
    : (items)=>Array.from(items||[]).sort((a,b)=>{
        const valueOf=(entry)=>{
          let value=String(entry&&entry.value!=null?entry.value:(entry&&entry.id!=null?entry.id:entry)||'');
          const provider=String(entry&&entry.providerId||'').trim();
          if(value.startsWith('@')){
            const prefix=provider?`@${provider}:`:'';
            if(prefix&&value.toLowerCase().startsWith(prefix.toLowerCase())) value=value.slice(prefix.length);
            else if(value.includes(':')) value=value.slice(value.indexOf(':')+1);
          }
          return value;
        };
        const av=valueOf(a);
        const bv=valueOf(b);
        // Locale-INDEPENDENT comparator contract — no localeCompare(numeric:true)
        // here, because the browser collation would tokenize digits under the
        // host locale and could disagree with the Python backend
        // ``_natural_model_id_key`` (review blocker 3, 2026-09-19). When the
        // contract function is in scope, delegate to it; otherwise inline the
        // shared [0-9] run split so an isolated eval harness still tokenizes
        // identically to the Python side.
        const _contract=typeof _modelPickerCompareContract==='function'
          ? _modelPickerCompareContract
          : null;
        if(_contract){
          const rawA=String(a&&a.value!=null?a.value:(a&&a.id!=null?a.id:a)||'');
          const rawB=String(b&&b.value!=null?b.value:(b&&b.id!=null?b.id:b)||'');
          return _contract(av,bv)||_contract(rawA,rawB);
        }
        const _runs=(s)=>String(s||'').toLowerCase().match(/[0-9]+|[^0-9]+/g)||[];
        const _cmpRuns=(x,y)=>{
          const _xd=/^[0-9]+$/.test(x), _yd=/^[0-9]+$/.test(y);
          if(_xd&&_yd){
            const _xc=(x.replace(/^0+/,'')||'0'), _yc=(y.replace(/^0+/,'')||'0');
            if(_xc.length!==_yc.length) return _xc.length<_yc.length?-1:1;
            if(_xc!==_yc) return _xc<_yc?-1:1;
            if(x!==y) return x<y?-1:1;
            return 0;
          }
          if(!_xd&&!_yd){
            if(x<y) return -1; if(x>y) return 1; return 0;
          }
          return _xd?-1:1;
        };
        const _cmpStr=(p,q)=>{
          const _rp=_runs(p), _rq=_runs(q);
          const _common=Math.min(_rp.length,_rq.length);
          for(let _i=0;_i<_common;_i++){
            const _c=_cmpRuns(_rp[_i],_rq[_i]);
            if(_c!==0) return _c;
          }
          if(_rp.length!==_rq.length) return _rp.length<_rq.length?-1:1;
          return 0;
        };
        const rawA=String(a&&a.value!=null?a.value:(a&&a.id!=null?a.id:a)||'');
        const rawB=String(b&&b.value!=null?b.value:(b&&b.id!=null?b.id:b)||'');
        return _cmpStr(av,bv)||_cmpStr(rawA,rawB);
      });
  // #7528 owner option B — WHERE the comparator applies (mirrors
  // _sortModelPickerOptions and api/config.py `_sort_picker_group_models`):
  // custom/aggregator groups (`custom`, `custom:<name>`) are natural-sorted
  // whole; built-in provider groups keep their curated rows in catalog order
  // and natural-sort only their `extra` rows (Show-more overflow, live
  // /v1/models additions) as one block after them.
  const _sortsWholeGroup=(providerId)=>{
    const pid=String(providerId||'').trim().toLowerCase();
    return pid==='custom'||pid.startsWith('custom:');
  };
  const _orderGroupRows=(rows,providerId)=>_sortsWholeGroup(providerId)
    ? _sortPickerEntries(rows)
    : rows.filter(m=>!m.extra).concat(_sortPickerEntries(rows.filter(m=>m.extra)));
  const _ensureGroupMeta=(groupKey,groupLabel,providerId,optgroup)=>{
    if(!_groupMeta.has(groupKey)){
      _groupMeta.set(groupKey,{
        key:groupKey,
        label:groupLabel||'',
        providerId:providerId||'',
        optgroup:optgroup||null,
        modelsEndpointError:null,
        modelCount:0,
        hiddenCount:0,
        endpointErrorOnly:false,
      });
      _groupOrder.push(groupKey);
    }
    return _groupMeta.get(groupKey);
  };
  const _vendorPrefix=(rawId)=>{
    const stripped=String(rawId||'').replace(/^@([^:]+:)+/,'');
    const slash=stripped.indexOf('/');
    return slash>0?stripped.slice(0,slash):'';
  };
  const SUB_GROUP_PROVIDERS=new Set(['openrouter','nous']);
  const SUB_GROUP_MIN_MODELS=8;
  for(const child of Array.from(sel.children)){
    if(child.tagName==='OPTGROUP'){
      const providerId=child.dataset&&child.dataset.provider?child.dataset.provider:'';
      const groupKey=providerId||child.label||`group-${_groupOrder.length}`;
      const groupMeta=_ensureGroupMeta(groupKey,child.label||'',providerId,child);
      let modelsEndpointError=null;
      if(child.dataset&&child.dataset.modelsEndpointError){
        try{ modelsEndpointError=JSON.parse(child.dataset.modelsEndpointError); }catch(_e){ modelsEndpointError=null; }
      }
      groupMeta.modelsEndpointError=modelsEndpointError;
      for(const opt of Array.from(child.children)){
        const rawValue=String(opt.value||'');
        const displayName=rawValue.startsWith('@custom:')
          ? getModelLabel(rawValue)
          : (opt.textContent||getModelLabel(rawValue));
        const entry={value:opt.value,name:esc(displayName),id:esc(opt.value),group:child.label||'',groupKey,providerId,modelsEndpointError,badge:_getConfiguredModelBadge(opt.value,_badgeMap,providerId),hiddenByDefault:false,extra:!!(opt.dataset&&opt.dataset.extra)};
        _modelData.push(entry);
        groupMeta.modelCount++;
      }
      for(const overflowModel of _readModelOverflowData(child)){
        const displayName=overflowModel.id.startsWith('@custom:')
          ? getModelLabel(overflowModel.id)
          : (overflowModel.label||getModelLabel(overflowModel.id));
        _modelData.push({
          value:overflowModel.id,
          name:esc(displayName),
          id:esc(overflowModel.id),
          group:child.label||'',
          groupKey,
          providerId,
          modelsEndpointError,
          badge:_getConfiguredModelBadge(overflowModel.id,_badgeMap,providerId),
          hiddenByDefault:true,
          extra:true,
        });
        groupMeta.modelCount++;
        groupMeta.hiddenCount++;
      }
      if(modelsEndpointError && !child.children.length && !groupMeta.hiddenCount){
        groupMeta.endpointErrorOnly=true;
        _modelData.push({value:`__models_endpoint_error__:${providerId||child.label||''}`,name:'',id:'',group:child.label||'',groupKey,providerId,modelsEndpointError,endpointErrorOnly:true});
      }
    }
    if(child.tagName==='OPTION'){
      const groupKey='__ungrouped__';
      _ensureGroupMeta(groupKey,'','',null);
      const rawValue=String(child.value||'');
      const displayName=rawValue.startsWith('@custom:')
        ? getModelLabel(rawValue)
        : (child.textContent||getModelLabel(rawValue));
      // Keep the option's own provider authority: _ensureModelOptionInDropdown
      // stamps dataset.provider on the temporary options it adds, and that
      // authority has to reach both places later comparisons read (the
      // structural providerId and the configured badge lookup). Storing
      // providerId:'' here let a badge-owned `@commandcode:model-a` row claim
      // providerless authority and suppress another provider's
      // same-normalized configured entries (#7290).
      const optionProviderId=_getOptionProviderId(child);
      _modelData.push({value:child.value,name:esc(displayName),id:esc(child.value),group:'',groupKey,providerId:optionProviderId,badge:_getConfiguredModelBadge(child.value,_badgeMap,optionProviderId),hiddenByDefault:false});
      _groupMeta.get(groupKey).modelCount++;
    }
  }
  for(const [modelId,badge] of Object.entries(_badgeMap)){
    if(_isEquivalentConfiguredModelEntry(modelId,badge,_modelData)) continue;
    _modelData.push({
      value:modelId,
      name:esc(getModelLabel(modelId)),
      id:esc(modelId),
      group:'',
      // Stamp the badge provider onto the appended row so its provider
      // authority is structural here instead of depending on the badge
      // fallback later (#7290).
      providerId:String((badge&&badge.provider)||''),
      badge,
    });
  }
  // Create search input FIRST before filterModels definition
  const _scopeNote=document.createElement('div');
  _scopeNote.className='model-scope-note';
  _scopeNote.textContent=opts.scopeNoteText||(t('model_scope_advisory')||'Applies to this conversation from your next message.');
  const _searchRow=document.createElement('div');
  _searchRow.className='model-search-row';
  _searchRow.innerHTML=`<input class="model-search-input" type="text" placeholder="${esc(t('model_search_placeholder')||'Search models…')}" spellcheck="false" autocomplete="off"><button class="model-search-clear" title="Clear search">${li('x',10)}</button>`;
  const _si=_searchRow.querySelector('.model-search-input');
  const _sc=_searchRow.querySelector('.model-search-clear');
  // Create custom model section elements
  const _custSep=document.createElement('div');
  _custSep.className='model-group model-custom-sep';
  _custSep.textContent=t('model_custom_label')||'Custom model ID';
  const _custRow=document.createElement('div');
  _custRow.className='model-custom-row';
  _custRow.innerHTML=`<input class="model-custom-input" type="text" placeholder="${esc(t('model_custom_placeholder')||'e.g. openai/gpt-5.4')}" spellcheck="false" autocomplete="off"><button class="model-custom-btn" title="Use this model">${li('plus',12)}</button>`;
  const _ci=_custRow.querySelector('.model-custom-input');
  const _cb=_custRow.querySelector('.model-custom-btn');
  const _configuredRank=(badge)=>{
    if(!badge) return Number.POSITIVE_INFINITY;
    if(badge.role==='primary') return 0;
    if(badge.role==='fallback'){
      const m=String(badge.label||'').match(/fallback\s+(\d+)/i);
      return m?Number(m[1]):999;
    }
    return 500;
  };
  const _selectedModelState=(typeof _modelStateForSelect==='function')?_modelStateForSelect(sel,sel.value):{model:sel&&sel.value||'',model_provider:null};
  const _modelProviderForSelectedBadge=(m)=>{
    const _provider=String((m&&m.providerId)||(m&&m.badge&&m.badge.provider)||((typeof _providerFromModelValue==='function')?_providerFromModelValue(m&&m.value):'')||'').trim();
    return (_provider&&_provider!=='default')?_provider:null;
  };
  const _isSelectedModelRow=(m)=>{
    const _rowModel=String((m&&m.value)||'');
    const _rowProvider=String(_modelProviderForSelectedBadge(m)||'');
    const _stateModel=String((_selectedModelState&&_selectedModelState.model)||(sel&&sel.value)||'');
    const _stateProvider=String((_selectedModelState&&_selectedModelState.model_provider)||'');
    // Normalize both sides to the same model/provider identity. Catalog rows
    // carry the qualified @custom:<slug>:<model> value while the outgoing
    // state model is bare (#6884) — a raw string comparison would leave no
    // row marked active/"Selected" after a restore. _modelPickerOptionIdentity
    // is the same identity used for picker dedup, so the row that survives is
    // exactly the one the send path resolves.
    const _norm=(model,provider)=>typeof _modelPickerOptionIdentity==='function'
      ?_modelPickerOptionIdentity(model,provider)
      :String(model||'');
    return _norm(_rowModel,_rowProvider)===_norm(_stateModel,_stateProvider)
      &&_rowProvider===_stateProvider;
  };
  const _selectedModelBadge=(m)=>_isSelectedModelRow(m)
    ?`<span class="model-opt-badge model-opt-badge--selected">${esc(t('model_badge_selected')||'Selected')}</span>`
    :'';
  // #9074: the backend's badge label is English ("Primary", "Fallback 2"), so
  // every renderer translates the role here. t() returns the key itself when
  // no locale has it, which falls back to the English text.
  const _badgeText=(key,english,...args)=>{
    const value=t(key,...args);
    return value&&value!==key?String(value):english;
  };
  const _modelBadgeLabel=(badge)=>{
    if(!badge) return '';
    const role=String(badge.role||'');
    const label=String(badge.label||'');
    if(role==='primary') return _badgeText('model_badge_primary','Primary');
    if(role==='fallback'){
      const index=(label.match(/(\d+)\s*$/)||[])[1]||'';
      return _badgeText('model_badge_fallback',`Fallback ${index}`.trim(),index).trim();
    }
    return label&&!label.includes('@')?label:_badgeText('model_group_configured','Configured');
  };
  const _renderProviderEndpointHint=(entry,parent)=>{
    if(!entry||!entry.label||!entry.modelsEndpointError) return;
    const hint=document.createElement('div');
    hint.className='model-provider-hint';
    hint.textContent=entry.modelsEndpointError.message||'Models endpoint could not be reached for this provider.';
    (parent||dd).appendChild(hint);
  };
  // Build a single model-option row (mirrors the main render loop's row markup),
  // used both by the main render and by the in-place overflow reveal below.
  const _buildModelRow=(m,withProviderChip)=>{
    const row=document.createElement('div');
    row.className='model-opt'+(_isSelectedModelRow(m)?' active':'');
    const badgeHtml=m.badge?`<span class="model-opt-badge model-opt-badge--${esc(m.badge.role||'configured')}">${esc(_modelBadgeLabel(m.badge))}</span>`:'';
    const _plainGroup=m.group?String(m.group).replace(/\s*\(\d+\s+of\s+\d+\)\s*$/,''):'';
    const providerChip=(_plainGroup&&withProviderChip)?`<span class="model-opt-provider">${esc(_plainGroup)}</span>`:'';
    row.innerHTML=`<div class="model-opt-top"><span class="model-opt-name">${esc(m.name)}</span>${badgeHtml}${_selectedModelBadge(m)}${providerChip}</div><span class="model-opt-id">${esc(m.id)}</span>`;
    row.onclick=()=>selectFromDropdown(m.value,m.providerId||(m.badge&&m.badge.provider)||null);
    return row;
  };
  const _expandOverflowGroup=(groupMetaEntry)=>{
    if(!groupMetaEntry||!groupMetaEntry.optgroup) return;
    const og=groupMetaEntry.optgroup;
    const groupKey=groupMetaEntry.key;
    const extraModels=_readModelOverflowData(og);
    // Nothing to reveal — no overflow tail advertised.
    if(!extraModels.length) return;
    // Append the overflow models to the source <select> so the dropdown's state
    // stays the source of truth (search, re-render, selection all see them).
    // NOTE: guard on extraModels.length (above), NOT on the append return value —
    // _appendOverflowOptionsToGroup returns the count of NEWLY-created <option>s
    // and returns 0 (while still clearing dataset.extraModels) when every overflow
    // model already existed as an option. Bailing on a 0 return would leave those
    // already-present-but-hidden rows unrevealed and the expander dead (#bug3).
    _appendOverflowOptionsToGroup(og,extraModels);
    // Full re-render fallback — the proven path. Used when the in-place reveal
    // can't run (minimal/headless DOM without CSS.escape/rAF/insertBefore, or any
    // unexpected failure). Produces the same end state: overflow appended,
    // expander gone, search term reapplied.
    const _fullReRender=()=>{
      const _term=(_si&&_si.value)||'';
      renderModelDropdown(opts);
      const ns=dd.querySelector('.model-search-input');
      if(ns){ ns.value=_term; (ns._listeners&&ns._listeners.input)?ns._listeners.input():ns.dispatchEvent(new Event('input')); }
    };
    // IN-PLACE reveal: build the newly-revealed rows and insert them directly into
    // the existing group wrapper (before the "Show more" expander), then remove
    // the expander. No full re-render — so the group stays open, every other
    // group keeps its collapsed/open state, and the scroll position is preserved.
    // The user lands on the first new row. Falls back to a full re-render if the
    // runtime lacks the DOM APIs this needs.
    const _canInPlace = typeof CSS!=='undefined' && CSS && typeof CSS.escape==='function'
      && typeof dd.querySelector==='function';
    if(!_canInPlace){ _fullReRender(); return; }
    let wrap, moreEl;
    try{
      wrap=dd.querySelector(`.model-group-body[data-group="${CSS.escape(groupKey)}"]`);
      moreEl=wrap?wrap.querySelector('.model-opt-more'):null;
    }catch(_){ _fullReRender(); return; }
    if(!wrap||!moreEl||typeof wrap.insertBefore!=='function'){
      _fullReRender();
      return;
    }
    try{
      const _plainLabel=String(groupMetaEntry.label||'').replace(/\s*\(\d+\s+of\s+\d+\)\s*$/,'');
      const _alreadyShown=new Set(Array.from(wrap.querySelectorAll('.model-opt .model-opt-id')).map(el=>el.textContent));
      let firstNewRow=null;
      for(const m of extraModels){
        if(!m||!m.id) continue;
        if(_alreadyShown.has(esc(m.id))) continue;
        const row=_buildModelRow({value:m.id,name:m.label||m.id,id:m.id,group:_plainLabel,groupKey,providerId:(og.dataset&&og.dataset.provider)||''},false);
        wrap.insertBefore(row,moreEl);
        if(!firstNewRow) firstNewRow=row;
      }
      // Sync the in-memory model data so a later _filterModels() re-render (e.g.
      // after a search is typed and cleared) keeps the group fully expanded
      // instead of snapping back to the capped view + a fresh "Show more". The
      // overflow rows were just appended to the live <select>, so flip their
      // _modelData entries to no-longer-hidden and zero the group's hidden count.
      for(const _md of _modelData){
        if(_md && _md.groupKey===groupKey && _md.hiddenByDefault){
          _md.hiddenByDefault=false;
        }
      }
      if(groupMetaEntry && typeof groupMetaEntry.hiddenCount==='number'){
        groupMetaEntry.hiddenCount=0;
      }
      // The group is now fully expanded — drop the "Show more" expander, and bump
      // the heading count to the full total. Also force the group OPEN (the user
      // just asked to see more of it) regardless of any prior collapsed state.
      moreEl.remove();
      wrap.style.display='';
      // Global group re-sort: the in-place reveal above appends overflow rows
      // before the expander, but every already-visible row keeps its old slot
      // — so a sorted visible head followed by a sorted overflow tail would
      // not be globally ordered ([z-*] visible … [a-*] revealed). Re-position
      // ALL `.model-opt` rows of the group in one picker-order pass so the
      // fully expanded group follows the option-B order below (#7528).
      // GUARD: a subgrouped group (OpenRouter/Nous with >= SUB_GROUP_MIN_MODELS
      // visible rows) nests rows inside `.model-group-body.sub` wrappers. The
      // in-place re-sort collects rows via `wrap.querySelectorAll('.model-opt')`
      // and `wrap.appendChild(...)` MOVES them into the outer wrapper, emptying
      // the subgroup bodies. Subgrouped groups need the full re-render path so
      // the existing partition/renderer re-creates the per-prefix bodies
      // (review blocker 1, 2026-09-19). Flat groups keep the in-place path
      // because it's a cheap contiguous-ordering pass and preserves scroll
      // position / group-open state across show-more.
      const _hasSubgroupBodies=!!(wrap.querySelector&&wrap.querySelector('.model-group-body.sub'));
      if(_hasSubgroupBodies){
        // Persist the user's "show more" intent on the global cross-render
        // force-open set BEFORE the full re-render. `_groupOpenState` is
        // rebuilt per render and defaults to collapsed for a non-selected
        // group, so without this add the re-render would re-collapse the
        // just-revealed group and hide the overflow rows the user asked
        // for (greptile P1 "Expanded group closes again", 2026-09-26).
        _forceOpenGroups.add(groupKey);
        _fullReRender();
        return;
      }
      try{
        const _allRows=Array.from(wrap.querySelectorAll('.model-opt'));
        const _rowIds=[];
        for(const _r of _allRows){
          const _idEl=_r.querySelector('.model-opt-id');
          const _id=_idEl?_idEl.textContent:'';
          if(_id) _rowIds.push({row:_r,id:_id});
        }
        if(_rowIds.length>1){
          const _groupProvider=(og.dataset&&og.dataset.provider)||'';
          const _cmpRows=(x,y)=>{
            const xKV=x.id.startsWith('@')?{id:x.id,providerId:_groupProvider}:{id:x.id};
            const yKV=y.id.startsWith('@')?{id:y.id,providerId:_groupProvider}:{id:y.id};
            return _compareModelPickerEntries(xKV,yKV,_groupProvider);
          };
          // #7528 owner option B: a built-in group keeps its curated rows in
          // place and sorts only its extra rows (revealed overflow + live
          // /v1/models rows) as one block after them; custom groups re-sort whole.
          const _extraIds=new Set();
          for(const _md of _modelData){
            if(_md&&_md.groupKey===groupKey&&_md.extra){ _extraIds.add(_md.id); _extraIds.add(_md.value); }
          }
          const _isExtraRow=_pair=>_extraIds.has(_pair.id);
          const _orderedRows=_sortsWholeGroup(_groupProvider)
            ? _rowIds.sort(_cmpRows)
            : _rowIds.filter(_pair=>!_isExtraRow(_pair)).concat(_rowIds.filter(_isExtraRow).sort(_cmpRows));
          for(const _pair of _orderedRows) wrap.appendChild(_pair.row);
        }
      }catch(_se){ /* keep revealed rows even if re-sort fails */ }
      _forceOpenGroups.add(groupKey);
      const heading=wrap.previousElementSibling;
      if(heading&&heading.classList&&heading.classList.contains('model-group')){
        const _total=wrap.querySelectorAll('.model-opt').length;
        heading.textContent=_total>1?`${_plainLabel} (${_total})`:_plainLabel;
        heading.classList.add('collapsible','open');
      }
      // Scroll so the first newly-revealed row sits near the top of the dropdown
      // viewport — the user asked to "land on the new models" after Show more,
      // not be reset to the top of the list and not have it jump unpredictably.
      if(firstNewRow && typeof firstNewRow.offsetTop==='number' && typeof requestAnimationFrame==='function'){
        const _targetTop=Math.max(0,firstNewRow.offsetTop-48);
        const _doScroll=()=>{ try{ dd.scrollTop=_targetTop;if(typeof _nudgeModelRowBelowStickyStack==='function') _nudgeModelRowBelowStickyStack(dd,firstNewRow); }catch(_){} };
        _doScroll();                                   // immediate
        requestAnimationFrame(()=>{ _doScroll(); requestAnimationFrame(_doScroll); });
        if(typeof setTimeout==='function') setTimeout(_doScroll,80); // after any refocus settles
      }
    }catch(_err){
      // Any unexpected DOM failure — fall back to the proven full re-render so
      // the overflow still gets revealed.
      _fullReRender();
    }
  };
  // Collapsible group state — persists across _filterModels calls
  const _groupOpenState={};
  let _prevHasSearch=false;  // tracks search->empty transition to reset open-state
  let _groupWrappers={};
  // The group that owns the currently-selected model. Groups start COLLAPSED by
  // default (#4279); the selected provider's group is the one exception so the
  // user always sees their active model without expanding anything. (#4279 + UX)
  const _selectedGroupKey=(()=>{
    const _selVal=String((sel&&sel.value)||'');
    if(!_selVal) return null;
    const _hit=_modelData.find(m=>m&&!m.endpointErrorOnly&&_isSelectedModelRow(m)) || _modelData.find(m=>m&&!m.endpointErrorOnly&&String(m.value||'')===_selVal);
    return _hit?_hit.groupKey:null;
  })();
  const _makeModelRow=(m,shouldRenderHeading)=>{
    const row=document.createElement('div');
    row.className='model-opt'+(_isSelectedModelRow(m)?' active':'');
    const badgeHtml=m.badge?`<span class="model-opt-badge model-opt-badge--${esc(m.badge.role||'configured')}">${esc(_modelBadgeLabel(m.badge))}</span>`:'';
    const _plainGroup=m.group?String(m.group).replace(/\s*\(\d+\s+of\s+\d+\)\s*$/,''):'';
    const _underOwnHeading=shouldRenderHeading&&!!(m.groupKey&&_groupWrappers[m.groupKey]);
    const providerChip=(_plainGroup&&!_underOwnHeading)?`<span class="model-opt-provider">${esc(_plainGroup)}</span>`:'';
    row.innerHTML=`<div class="model-opt-top"><span class="model-opt-name">${esc(m.name)}</span>${badgeHtml}${_selectedModelBadge(m)}${providerChip}</div><span class="model-opt-id">${esc(m.id)}</span>`;
    row.onclick=()=>selectFromDropdown(m.value,m.providerId||(m.badge&&m.badge.provider)||null);
    return row;
  };
  const _filterModels=(term)=>{
    // Preserve focus across the re-render if the search input already had it — so a
    // touch user typing a query (where autoFocusSearch is suppressed to avoid the
    // initial keyboard pop) doesn't lose focus mid-word on each keystroke re-render.
    const _hadFocus=(typeof document!=='undefined')&&document.activeElement===_si;
    term=term.trim().toLowerCase();
    const hasSearch=!!term;
    // On a fresh search, expand all groups so every match is visible (#collapse).
    if(hasSearch) for(const k in _groupOpenState) _groupOpenState[k]=true;
    // When a search is CLEARED (search -> empty), reset the per-group open state
    // so the collapsed-except-selected default re-applies — otherwise every group
    // the search auto-expanded would stay open, defeating the collapse UX. Groups
    // the user explicitly expanded via "Show more" (_forceOpenGroups) and the
    // selected group remain open through the defaulting logic below.
    else if(_prevHasSearch){ for(const k in _groupOpenState) delete _groupOpenState[k]; }
    _prevHasSearch=hasSearch;
    const found=new Set();
    // Fold whitespace/hyphens/dots on both sides so "ox alpha", "ox-alpha" and
    // "ox.alpha" all match the same model (OpenRouter display names use spaces,
    // ids use slashes/hyphens) (#7228).
    const _foldModelSearch=(s)=>String(s||'').toLowerCase().replace(/[\s._-]+/g,'');
    const foldTerm=_foldModelSearch(term);
    for(const m of _modelData){
      const name=m.name.toLowerCase();
      const id=m.id.toLowerCase();
      if(name.includes(term)||id.includes(term)
         ||(foldTerm&&(_foldModelSearch(name).includes(foldTerm)||_foldModelSearch(id).includes(foldTerm)))){
        found.add(m.value);
      }
    }
    const matches=(m)=>!term||found.has(m.value);
    const configuredCandidates=_modelData
      .filter(m=>m.badge&&matches(m));
    const configuredBySemanticKey=new Map();
    const semanticKeyByEntry=new Map();
    const _configuredProviderKey=(m)=>String((m&&m.badge&&m.badge.provider)||_providerFromModelValue(m&&m.value)||'').toLowerCase();
    const _configuredModelKey=(m)=>_configuredModelIdentity(m&&m.value||'',_configuredProviderKey(m));
    const _sendsProviderAlias=(m)=>{
      const p=_configuredProviderKey(m);
      if(!p) return false;
      const s=String(m&&m.value||'').trim().toLowerCase();
      const at=`@${p}:`;
      const w=(s.startsWith(at)?s.slice(at.length):s).replace(/-/g,'.');
      return w.startsWith(`${p.replace(/-/g,'.')}/`);
    };
    const _configuredDisplayPriority=(m)=>{
      // Prefer plain IDs over provider-qualified aliases for readability.
      const v=String((m&&m.value)||'');
      if(v.startsWith('@')) return 0;
      if(v.includes('/')) return 1;
      return 2;
    };
    for(const candidate of configuredCandidates){
      // One configured entry (Primary, Fallback N) is one Configured row. The
      // backend also badges spellings it linked across a vendor namespace
      // (`qwen3` and `Qwen/qwen3`, via _norm_model_id), which the identity
      // keeps apart, so a later row showing an entry already placed joins
      // that row's key (#8756). The badge names the entry, so its own provider
      // (none for a providerless badge) keys it, not the row's routing prefix.
      const entryKey=candidate.badge.label?`${String(candidate.badge.provider||'').toLowerCase()}::${candidate.badge.role||''}::${candidate.badge.label}`:'';
      const semanticKey=(entryKey&&semanticKeyByEntry.get(entryKey))||`${_configuredProviderKey(candidate)}::${_configuredModelKey(candidate)}`;
      if(entryKey&&!semanticKeyByEntry.has(entryKey)) semanticKeyByEntry.set(entryKey,semanticKey);
      const existing=configuredBySemanticKey.get(semanticKey);
      if(!existing){
        configuredBySemanticKey.set(semanticKey,candidate);
        continue;
      }
      // A row that sends `<provider>/<model>` is an alias of the configured id;
      // a row that sends the configured id itself always wins the Configured slot.
      const candidateAlias=_sendsProviderAlias(candidate);
      const existingAlias=_sendsProviderAlias(existing);
      if(candidateAlias!==existingAlias){
        if(!candidateAlias) configuredBySemanticKey.set(semanticKey,candidate);
        continue;
      }
      const candidatePriority=_configuredDisplayPriority(candidate);
      const existingPriority=_configuredDisplayPriority(existing);
      // Same model, same priority: the shorter spelling carries fewer routing
      // wrappers, so it is the native configured id rather than a typed alias.
      const sameIdentityShorter=candidatePriority===existingPriority
        &&_configuredModelKey(candidate)===_configuredModelKey(existing)
        &&String(candidate.value||'').length<String(existing.value||'').length;
      if(candidatePriority>existingPriority||sameIdentityShorter){
        configuredBySemanticKey.set(semanticKey,candidate);
      }
    }
    const configuredModels=[...configuredBySemanticKey.values()]
      .sort((a,b)=>{
        const configuredRankA=_configuredRank(a.badge);
        const configuredRankB=_configuredRank(b.badge);
        if(configuredRankA!==configuredRankB) return configuredRankA-configuredRankB;
        return a.name.localeCompare(b.name);
      });
    const configuredIds=new Set(configuredModels.map(m=>m.value));
    // A hidden row stays out of the Show-more count only when a Configured row
    // already sends its wire id (provider plus value less `@provider:`,
    // dash-folded); a row that sends `<provider>/<model>`, or the same bare id
    // to another provider, is a different route and stays reachable.
    const _configuredWireKey=(m)=>{
      const p=_configuredProviderKey(m);
      const s=String(m&&m.value||'').trim().toLowerCase();
      const at=`@${p}:`;
      return `${p}::${(p&&s.startsWith(at)?s.slice(at.length):s).replace(/-/g,'.')}`;
    };
    const configuredWireKeys=new Set(configuredModels.map(_configuredWireKey));
    const _effectiveHiddenCount=(groupKey)=>_modelData.filter(m=>
      m.groupKey===groupKey
      && m.hiddenByDefault
      && !configuredWireKeys.has(_configuredWireKey(m))
    ).length;
    dd.innerHTML='';
    dd.appendChild(_scopeNote);
    dd.appendChild(_searchRow);
    dd.appendChild(_custSep);
    dd.appendChild(_custRow);
    if(configuredModels.length){
      const configuredHeading=document.createElement('div');
      configuredHeading.className='model-group';
      configuredHeading.textContent=t('model_group_configured')||'Configured';
      dd.appendChild(configuredHeading);
      // 为了显示原始ID，建立 badgeKeyMap: badge对象->原始key
      const badgeKeyMap = new Map();
      for(const [k, v] of Object.entries(_badgeMap)){
        badgeKeyMap.set(v, k);
      }
      for(const m of configuredModels){
        const row=document.createElement('div');
        row.className='model-opt'+(_isSelectedModelRow(m)?' active':'');
        let badgeLabel = '';
        let badgeTitle = '';
        if (m.badge) {
          // #8733: the chip shows the readable role the group rows already use
          // ("Primary", "Fallback 2") instead of the matched config key. That key
          // can be an '@provider:model' routing spelling, which wraps the chip onto
          // its own line on desktop and breaks mid-string on ~320px phones. The key
          // stays reachable on the row subtitle, and the chip's title keeps master's
          // full "key (provider)" text, so the provider the chip used to name isn't lost.
          const rawId = badgeKeyMap.get(m.badge) || m.value || m.badge.label || 'Configured';
          badgeLabel = _modelBadgeLabel(m.badge);
          badgeTitle = rawId;
          if(m.badge.provider){
            const providerName=String(m.badge.provider).replace(/^custom:/,'').split('/')[0];
            badgeTitle += ` (${providerName})`;
          }
        }
        const badgeAttrs = badgeTitle ? ` title="${esc(badgeTitle)}"` : '';
        const badgeHtml=m.badge?`<span${badgeAttrs} class="model-opt-badge model-opt-badge--${esc(m.badge.role||'configured')}">${esc(badgeLabel)}</span>`:'';
        // #9074: a title is out of reach on touch and keyboard, so the provider
        // the chip used to name gets the muted pill the group rows use. It sits
        // beside the chip rather than inside it, and ellipsizes on narrow phones.
        // It names the provider the click selects, from that provider's own group:
        // m.group can be the backend's injected "Default" group, or empty.
        const providerId=String((m.badge&&m.badge.provider)||m.providerId||'');
        const providerMeta=_groupMeta.get(providerId);
        const providerLabel=providerMeta?String(providerMeta.label||'').replace(/\s*\(\d+\s+of\s+\d+\)\s*$/,''):'';
        const providerName=(providerLabel&&providerLabel!=='Default')?providerLabel
          :providerId.replace(/^custom:/,'').split('/')[0];
        // A short name keeps its full width and wraps whole: an ellipsis on it
        // leaves a stub ("Ope…") that can't tell OpenAI from OpenRouter.
        const providerFit=providerName.length<=14?' model-opt-provider--fit':'';
        const providerChip=providerName
          ?`<span class="model-opt-provider model-opt-provider--configured${providerFit}" title="${esc(providerName)}">${esc(providerName)}</span>`
          :'';
        // #8733: the chip no longer carries the routing key, so the matched key
        // rides on the chip's title. The subtitle stays the option id, which the
        // Configured section has always shown.
        row.innerHTML=`<div class="model-opt-top"><span class="model-opt-name">${m.name}</span>${badgeHtml}${_selectedModelBadge(m)}${providerChip}</div><span class="model-opt-id">${esc(m.id)}</span>`;
        row.onclick=()=>selectFromDropdown(m.value,(m.badge&&m.badge.provider)||m.providerId||null);
        dd.appendChild(row);
      }
    }
    for(const groupKey of _groupOrder){
      const meta=_groupMeta.get(groupKey);
      if(!meta) continue;
      const hiddenCount=_effectiveHiddenCount(groupKey);
      const groupRows=_orderGroupRows(_modelData.filter(m=>
        m.groupKey===groupKey
        && !configuredIds.has(m.value)
        && !m.endpointErrorOnly
        && matches(m)
        && (!m.hiddenByDefault || !!term)
      ),meta.providerId);
      const shouldRenderHeading=!!meta.label&&(groupRows.length||meta.endpointErrorOnly||(!term&&hiddenCount));
      if(shouldRenderHeading){
        const heading=document.createElement('div');
        heading.className='model-group';
        // When COLLAPSED (hiddenCount>0) keep the backend-decorated label verbatim
        // ("Nous (2 of 4)") so the overflow count shows. When EXPANDED, strip that
        // decoration and append the rendered-row count, otherwise the heading reads
        // "Nous (2 of 4) (4)" (double count). Count rendered rows, not modelCount,
        // so hoisted-configured models aren't double-counted. (#3691)
        const count=hiddenCount?0:groupRows.length;
        const _plainLabel=String(meta.label||'').replace(/\s*\(\d+\s+of\s+\d+\)\s*$/,'');
        // The backend's "(a of b)" is fixed at load time. Restoring an overflow model
        // moves it from the hidden tail into the group, so recompute "a" from what is
        // still hidden; otherwise the collapsed heading undercounts the rows below it.
        let collapsedLabel=meta.label;
        const _ofMatch=hiddenCount?String(meta.label||'').match(/\((\d+)\s+of\s+(\d+)\)\s*$/):null;
        if(_ofMatch){
          const total=Number(_ofMatch[2]);
          const stillHidden=_modelData.filter(m=>m.groupKey===groupKey&&m.hiddenByDefault).length;
          const shown=Math.max(0,Math.min(total,total-stillHidden));
          if(shown!==Number(_ofMatch[1])) collapsedLabel=`${_plainLabel} (${shown} of ${total})`;
        }
        heading.textContent=count>1?`${_plainLabel} (${count})`:collapsedLabel;
        dd.appendChild(heading);
        const wrapper=document.createElement('div');
        wrapper.className='model-group-body';
        wrapper.dataset.group=groupKey;
        // A group carrying a provider endpoint-error hint must stay visible by
        // default — otherwise the "models endpoint unreachable" warning is hidden
        // inside a collapsed body and the user never sees it. (#2540 surface)
        const _hasEndpointError=!!(meta&&(meta.modelsEndpointError||meta.endpointErrorOnly));
        if(hasSearch) _groupOpenState[groupKey]=true;
        else if(_forceOpenGroups.has(groupKey)) _groupOpenState[groupKey]=true;
        else if(_hasEndpointError) _groupOpenState[groupKey]=true;
        else if(!(groupKey in _groupOpenState)) _groupOpenState[groupKey]=(groupKey===_selectedGroupKey);
        if(!_groupOpenState[groupKey]) wrapper.style.display='none';
        else heading.classList.add('open');
        heading.classList.add('collapsible');
        dd.appendChild(wrapper);
        _groupWrappers[groupKey]=wrapper;
        // Render the provider endpoint-error hint inside the collapsible group
        // so it collapses/expands with it (the group is force-opened above when
        // an error is present, so the hint stays visible by default).
        _renderProviderEndpointHint(meta,wrapper);
        heading.addEventListener('click',(e)=>{
          e.stopPropagation();
          const w=dd.querySelector(`.model-group-body[data-group="${CSS.escape(groupKey)}"]`);
          if(!w) return;
          const closed=w.style.display==='none';
          w.style.display=closed?'':'none';
          _groupOpenState[groupKey]=closed;
          // Keep the cross-render force-open intent in sync with manual toggles:
          // collapsing a previously overflow-expanded group should let it
          // re-collapse on the next render too.
          if(closed) _forceOpenGroups.add(groupKey); else _forceOpenGroups.delete(groupKey);
          heading.classList.toggle('open',closed);
        });
        const useSubGroups=(
          SUB_GROUP_PROVIDERS.has(meta.providerId) &&
          groupRows.length>=SUB_GROUP_MIN_MODELS
        );
        if(useSubGroups){
          const byPrefix=new Map();
          for(const m of groupRows){
            const pfx=_vendorPrefix(m.value)||'other';
            if(!byPrefix.has(pfx)) byPrefix.set(pfx,[]);
            byPrefix.get(pfx).push(m);
          }
          const sorted=[...byPrefix.entries()].sort((a,b)=>{
            if(a[0]==='other') return 1;
            if(b[0]==='other') return -1;
            return b[1].length-a[1].length;
          });
          for(const [pfx,pfxRows] of sorted){
            const orderedPrefixRows=_orderGroupRows(pfxRows,meta.providerId);
            if(pfxRows.length>=2){
              const subKey=`${groupKey}::${pfx}`;
              if(!(subKey in _groupOpenState)) _groupOpenState[subKey]=true;
              if(hasSearch) _groupOpenState[subKey]=true;
              const subHeading=document.createElement('div');
              subHeading.className='model-group sub collapsible';
              subHeading.dataset.group=subKey;
              if(_groupOpenState[subKey]) subHeading.classList.add('open');
              subHeading.textContent=pfx;
              const subWrapper=document.createElement('div');
              subWrapper.className='model-group-body sub';
              subWrapper.dataset.group=subKey;
              if(!_groupOpenState[subKey]) subWrapper.style.display='none';
              subHeading.addEventListener('click',(e)=>{
                e.stopPropagation();
                const closed=subWrapper.style.display==='none';
                subWrapper.style.display=closed?'':'none';
                _groupOpenState[subKey]=closed;
                subHeading.classList.toggle('open',closed);
              });
              wrapper.appendChild(subHeading);
              wrapper.appendChild(subWrapper);
              for(const m of orderedPrefixRows) subWrapper.appendChild(_makeModelRow(m,shouldRenderHeading));
            } else {
              for(const m of orderedPrefixRows) wrapper.appendChild(_makeModelRow(m,shouldRenderHeading));
            }
          }
        } else {
          for(const m of groupRows) wrapper.appendChild(_makeModelRow(m,shouldRenderHeading));
        }
      } else {
        for(const m of groupRows) dd.appendChild(_makeModelRow(m,shouldRenderHeading));
      }
      if(!term&&hiddenCount){
        const showAll=document.createElement('div');
        showAll.className='model-opt-more';
        showAll.tabIndex=0;
        showAll.setAttribute('role','button');
        const _moreLabel=esc(t('model_show_all_models',hiddenCount)||`Show ${hiddenCount} more`);
        showAll.innerHTML=`<span class="model-opt-more-chevron" aria-hidden="true"></span><span class="model-opt-more-label">${_moreLabel}</span>`;
        const _doExpand=()=>{
          // The reveal itself (in-place row insert + open + scroll-to-new) is
          // handled by _expandOverflowGroup; just trigger it.
          _expandOverflowGroup(meta);
        };
        showAll.onclick=(e)=>{
          if(e&&typeof e.stopPropagation==='function') e.stopPropagation();
          _doExpand();
        };
        showAll.addEventListener('keydown',e=>{
          if(e.key==='Enter'||e.key===' '){
            e.preventDefault();
            _doExpand();
          }
        });
        // Keep the expander inside the collapsible group so it hides/shows with it.
        if(_groupWrappers[groupKey]) _groupWrappers[groupKey].appendChild(showAll);
        else dd.appendChild(showAll);
      }
    }
    if(term&&found.size===0){
      const noResult=document.createElement('div');
      noResult.className='model-search-no-results';
      noResult.textContent=t('model_search_no_results')||'No models found';
      noResult.style.padding='12px 14px';
      noResult.style.color='var(--muted)';
      noResult.style.textAlign='center';
      dd.appendChild(noResult);
    }
    // Rebuilding replaced every child, so focus must be handed to the nodes that
    // exist NOW: `_si` is the pre-render input, and focusing a detached node is a
    // no-op in a browser. Restore the search input for a user who was typing in
    // it (`_hadFocus`) or whose input a top-level re-render replaced
    // (`_searchHadFocusBefore`); otherwise hand the container back so arrow-key
    // navigation survives a background refresh.
    const _siNow=dd.querySelector('.model-search-input');
    if(_autoFocusSearch||_hadFocus||_searchHadFocusBefore){
      if(_siNow){ try{ _siNow.focus(); }catch(_e){} }
    }else if(_ddHadFocusBefore){
      try{ dd.focus({preventScroll:true}); }catch(_e){ try{ dd.focus(); }catch(_e2){} }
    }
  };
  _si.addEventListener('input',()=>_filterModels(_si.value));
  // Keyboard navigation through filtered model rows (#2791).
  const _visibleModelRows=()=>Array.from(dd.querySelectorAll('.model-opt,.model-opt-more')).filter(el=>{
    let node=el.parentElement;
    while(node&&node!==dd){
      if(node.classList.contains('model-group-body')&&node.style.display==='none') return false;
      node=node.parentElement;
    }
    return true;
  });
  const _activeRowIndex=(rows)=>rows.findIndex(r=>r.classList.contains('is-highlighted'));
  const _highlightRow=(rows,idx)=>{
    for(const r of rows) r.classList.remove('is-highlighted');
    if(idx<0||idx>=rows.length) return;
    const row=rows[idx];
    row.classList.add('is-highlighted');
    if(typeof row.scrollIntoView==='function') row.scrollIntoView({block:'nearest'});
    if(typeof _nudgeModelRowBelowStickyStack==='function') _nudgeModelRowBelowStickyStack(dd,row);
  };
  // Keyboard contract for the picker, shared so it works whether focus sits on
  // the search input (desktop open, or a user who tapped it) or on the dropdown
  // container (touch-only open). Escape closes, arrows move the highlight, Enter
  // picks it, and a printable character starts a search.
  const _modelPickerKey=(e)=>{
    // Innermost layer first: stop the key here so the document-level Escape handler
    // (boot.js) does not also close the Settings panel, clear the session search or
    // cancel a message edit behind the picker. A second Escape reaches those.
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeDropdown();return;}
    // Printable character while the CONTAINER holds focus (touch-only device with
    // a hardware keyboard, or a container focused by assistive tech). Hand it to
    // the search box. Without preventDefault+stopPropagation the key ALSO reaches
    // the global j/k session switcher in sessions.js and changes the chat behind
    // the open menu, while the filter stays empty.
    if(e.target===dd&&typeof e.key==='string'&&e.key.length===1
       &&!e.ctrlKey&&!e.metaKey&&!e.altKey){
      e.preventDefault();
      if(typeof e.stopPropagation==='function') e.stopPropagation();
      const si=dd.querySelector('.model-search-input');
      if(si){
        si.focus();
        si.value=(typeof si.value==='string'?si.value:'')+e.key;
        // Programmatic value changes don't fire `input`; dispatch it so the real
        // filtering listener runs (the minimal-DOM harness feeds the same event
        // through its listener list). Fall back to the filter directly.
        try{ si.dispatchEvent(new Event('input',{bubbles:true})); }
        catch(_e){ try{ _filterModels(si.value); }catch(_e2){} }
      }
      return;
    }
    if(e.key==='ArrowDown'||e.key==='ArrowUp'||e.key==='Enter'){
      const rows=_visibleModelRows();
      if(!rows.length){if(e.key==='Enter') e.preventDefault();return;}
      const cur=_activeRowIndex(rows);
      if(e.key==='ArrowDown'){e.preventDefault();_highlightRow(rows,cur<0?0:Math.min(rows.length-1,cur+1));return;}
      if(e.key==='ArrowUp'){e.preventDefault();_highlightRow(rows,cur<=0?rows.length-1:cur-1);return;}
      if(e.key==='Enter'){
        e.preventDefault();
        const pick=cur>=0?rows[cur]:rows[0];
        if(pick) pick.click();
      }
    }
  };
  _si.addEventListener('keydown',e=>{_modelPickerKey(e);});
  // The container only handles keys when IT holds focus (`e.target!==dd` returns
  // early), so events bubbling up from the search/custom inputs are never handled
  // twice. Bind ONCE and dispatch through a slot the current render refreshes:
  // `dd` survives every re-render (only its children are replaced), so
  // re-binding would stack duplicate listeners, while a closure captured at first
  // render would keep pointing at the detached search input.
  dd._modelPickerKey=_modelPickerKey;
  if(!dd._modelPickerKeyBound){
    dd._modelPickerKeyBound=true;
    dd.addEventListener('keydown',e=>{
      if(e.target!==dd) return;
      if(typeof dd._modelPickerKey==='function') dd._modelPickerKey(e);
    });
  }
  _si.addEventListener('click',e=>e.stopPropagation());
  _sc.onclick=()=>{ _si.value=''; _filterModels(''); _si.focus(); };
  _sc.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){ _si.value=''; _filterModels(''); _si.focus(); e.preventDefault(); }});
  const _applyCustom=()=>{const v=_ci.value.trim();if(!v)return;selectFromDropdown(v,null);_ci.value='';};
  _cb.onclick=_applyCustom;
  _ci.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();_applyCustom();}if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeDropdown();}});
  _ci.addEventListener('click',e=>e.stopPropagation());
  dd.appendChild(_scopeNote);
  dd.appendChild(_searchRow);
  dd.appendChild(_custSep);
  dd.appendChild(_custRow);
  _filterModels('');
}

async function selectModelFromDropdown(value){
  const preferredProviderId=arguments[1];
  const sel=$('modelSelect');
  if(!sel) { closeModelDropdown(); return; }
  const provider=String(preferredProviderId||'').trim()||null;
  const currentState=(typeof _modelStateForSelect==='function')
    ? _modelStateForSelect(sel, sel.value)
    : {model:sel.value,model_provider:null};
  const sameModel=String(currentState.model||'')===String(value||'');
  const sameProvider=String(currentState.model_provider||'')===String(provider||'');
  if(sameModel&&sameProvider){ closeModelDropdown(); return; }
  if(S.session){
    const sessionModelChanged = String(S.session.model || '') !== String(value || '')
      || String(S.session.model_provider || '') !== String(provider || '');
    if(sessionModelChanged){
      S.session.last_used_model = null;
      S.session.gateway_routing = null;
    }
  }
  // Resolve the provider-specific option so duplicate bare IDs (e.g. gpt-5.5
  // under OpenAI Codex vs OpenRouter) update session model_provider correctly.
  if(typeof _ensureModelOptionInDropdown==='function'){
    _ensureModelOptionInDropdown(value, sel, provider);
  }else{
    sel.value=value;
  }
  syncModelChip();
  closeModelDropdown();
  if(typeof sel.onchange==='function') await sel.onchange();
}

// The scope note and the search row are both sticky. Measure the live note
// height (it wraps to two lines in longer locales / narrow sheets) so the
// search row pins exactly under the note instead of a hard-coded 34px.
function _syncModelDropdownStickyInsets(dd){
  if(!dd||typeof dd.querySelector!=='function'||!dd.style) return;
  const note=dd.querySelector('.model-scope-note');
  const noteH=(note&&typeof note.getBoundingClientRect==='function')?Math.floor(note.getBoundingClientRect().height):0;
  if(typeof dd.style.setProperty==='function') dd.style.setProperty('--model-scope-note-h',noteH+'px');
}
// scrollIntoView does not know about the pinned note + search stack, so a
// nearest-scroll (arrow keys) or a clamped centre-scroll (open) can park the
// row underneath it. Nudge the list so the row's top clears the stack; no-op
// when it already does.
function _nudgeModelRowBelowStickyStack(dd,row){
  if(!dd||!row||typeof row.getBoundingClientRect!=='function'||typeof dd.querySelector!=='function') return;
  const bottomOf=(el)=>(el&&typeof el.getBoundingClientRect==='function')?el.getBoundingClientRect().bottom:0;
  const stack=Math.max(bottomOf(dd.querySelector('.model-scope-note')),bottomOf(dd.querySelector('.model-search-row')));
  const top=row.getBoundingClientRect().top;
  if(top<stack) dd.scrollTop-=Math.ceil(stack-top);
}
async function toggleModelDropdown(){
  const dd=$('composerModelDropdown');
  const chip=$('composerModelChip');
  const sel=$('modelSelect');
  if(!dd||!chip||!sel) return;
  const open=dd.classList.contains('open');
  if(open){closeModelDropdown(); return;}
  if(typeof closeProfileDropdown==='function') closeProfileDropdown();
  if(typeof closeWsDropdown==='function') closeWsDropdown();
  if(typeof closeReasoningDropdown==='function') closeReasoningDropdown();
  if(typeof closeToolsetsDropdown==='function') closeToolsetsDropdown();
  if(typeof window._ensureModelDropdownReady==='function'){
    const ready=window._ensureModelDropdownReady();
    if(ready&&typeof ready.catch==='function') ready.catch(()=>{});
  }
  if(dd.classList.contains('open')) return;
  renderModelDropdown({label:'Conversation model'});
  dd.classList.add('open');
  _positionModelDropdown();
  _syncModelDropdownStickyInsets(dd);
  const activeRow=dd.querySelector('.model-opt.active');
  if(activeRow&&typeof activeRow.scrollIntoView==='function') activeRow.scrollIntoView({block:'center'});
  _nudgeModelRowBelowStickyStack(dd,activeRow);
  chip.classList.add('active');
  chip.setAttribute('aria-expanded','true');
  const mobileAction=$('composerMobileModelAction');
  if(mobileAction){
    mobileAction.classList.add('active');
    mobileAction.setAttribute('aria-expanded','true');
  }
  // Hand keyboard focus to the target this device expects: the search box when a
  // keyboard is in play (type immediately, IME works), the container on a
  // touch-only device (no software keyboard over the list). Runs AFTER
  // _positionModelDropdown because the phone path reparents the menu onto <body>
  // and a reparent detaches the focused node.
  _focusModelPicker(dd);
}

// Closing a picker that still holds keyboard focus hands focus back to the button
// that opened it (the menu-button pattern). Otherwise the focused node is hidden,
// focus falls to <body>, Tab restarts at the page edge, and the next `k` switches
// the conversation through the global J/K binding (which ignores keys on buttons).
// Only when focus is still inside the picker: a close caused by a click elsewhere,
// or by another panel that already moved focus, keeps that target. Must run before
// the phone path's reparent in closeModelDropdown, which detaches the focused node.
function _returnModelPickerFocus(dd, anchors){
  if(!dd||typeof document==='undefined') return;
  const active=document.activeElement;
  if(!active||!(active===dd||(typeof dd.contains==='function'&&dd.contains(active)))) return;
  for(const el of anchors||[]){
    if(!el||el.disabled||typeof el.focus!=='function') continue;
    // A display:none anchor (the desktop chip on a phone, the phone action on a
    // desktop) has no layout box, and focusing it would be a silent no-op.
    if(typeof el.getClientRects==='function'&&!el.getClientRects().length) continue;
    try{el.focus({preventScroll:true});}catch(_){continue;}
    if(document.activeElement===el) return;
  }
}

function closeModelDropdown(){
  const dd=$('composerModelDropdown');
  const chip=$('composerModelChip');
  const mobileAction=$('composerMobileModelAction');
  if(dd&&dd.classList.contains('open')&&typeof _returnModelPickerFocus==='function') _returnModelPickerFocus(dd,[mobileAction,chip]);
  if(dd) dd.classList.remove('open');
  if(chip){
    chip.classList.remove('active');
    chip.setAttribute('aria-expanded','false');
  }
  if(mobileAction){
    mobileAction.classList.remove('active');
    mobileAction.setAttribute('aria-expanded','false');
  }
  // If the phone path reparented the menu onto <body>, put it back in the
  // footer and clear the fixed-position inline styles so the DOM returns to its
  // baseline shape and the next desktop open anchors correctly (#6080).
  if(typeof _restoreModelDropdownHome==='function') _restoreModelDropdownHome();
}

function closeSettingsModelDropdown(){
  const dd=$('settingsModelDropdown');
  const chip=$('settingsModelChip');
  if(dd&&dd.classList.contains('open')&&typeof _returnModelPickerFocus==='function') _returnModelPickerFocus(dd,[chip]);
  if(dd) dd.classList.remove('open');
  if(chip){
    chip.classList.remove('active');
    chip.setAttribute('aria-expanded','false');
  }
}

function syncSettingsModelChip(){
  const sel=$('settingsModel');
  const chip=$('settingsModelChip');
  if(!sel||!chip) return;
  const opt=sel.selectedOptions&&sel.selectedOptions[0];
  const text=(opt&&opt.textContent)||getModelLabel(sel.value||'')||t('settings_label_model')||'Default Model';
  chip.textContent=text;
  chip.title=sel.value||text;
}

function selectSettingsModelFromDropdown(value,preferredProviderId){
  const sel=$('settingsModel');
  if(!sel){closeSettingsModelDropdown();return;}
  const provider=String(preferredProviderId||'').trim()||null;
  if(typeof _ensureModelOptionInDropdown==='function'){
    _ensureModelOptionInDropdown(value,sel,provider);
  }else{
    sel.value=value;
    if(typeof syncSettingsModelChip==='function') syncSettingsModelChip();
  }
  closeSettingsModelDropdown();
  try{
    if(typeof Event==='function') sel.dispatchEvent(new Event('change',{bubbles:true}));
    else if(typeof sel.onchange==='function') sel.onchange();
  }catch(_){}
}

function openSettingsModelDropdown(){
  const dd=$('settingsModelDropdown');
  const sel=$('settingsModel');
  const chip=$('settingsModelChip');
  if(!dd||!sel) return;
  // Same single rule as the composer picker (see _modelPickerFocusTarget): a
  // device with a keyboard focuses the search box after the dropdown is visible,
  // a touch-only device focuses the container so no IME covers the list. The
  // setTimeout keeps the async ordering upstream already needed for this panel.
  renderModelDropdown({
    dropdownId:'settingsModelDropdown',
    selectId:'settingsModel',
    forceOpenKey:'settingsModel',
    closeDropdown:closeSettingsModelDropdown,
    selectModel:selectSettingsModelFromDropdown,
    scopeNoteText:t('settings_desc_model')||'Used for new conversations. Existing conversations keep their selected model.',
    label:t('settings_label_model')||'Default Model',
  });
  dd.classList.add('open');
  if(chip){
    chip.classList.add('active');
    chip.setAttribute('aria-expanded','true');
  }
  setTimeout(()=>{ _focusModelPicker(dd); },0);
}

function toggleSettingsModelDropdown(){
  const dd=$('settingsModelDropdown');
  if(dd&&dd.classList.contains('open')){closeSettingsModelDropdown();return;}
  openSettingsModelDropdown();
}

function mountSettingsModelPicker(){
  const chip=$('settingsModelChip');
  const sel=$('settingsModel');
  if(!chip||!sel) return;
  syncSettingsModelChip();
  if(!chip._settingsModelPickerBound){
    chip._settingsModelPickerBound=true;
    chip.addEventListener('click',e=>{
      e.preventDefault();
      e.stopPropagation();
      toggleSettingsModelDropdown();
    });
    chip.addEventListener('keydown',e=>{
      if(e.key==='Enter'||e.key===' '||e.key==='ArrowDown'){
        e.preventDefault();
        toggleSettingsModelDropdown();
      }
    });
  }
}

// visualViewport resize/scroll fire on mobile when the on-screen keyboard opens
// or the URL bar collapses/expands — the phone dropdown is fixed to the visual
// viewport, so it must be re-measured against the new offsets. Coalesce with rAF
// so a burst of scroll/resize events triggers at most one reposition per frame.
let _modelDropdownRepositionScheduled=false;
function _repositionOpenModelDropdown(){
  const dd=$('composerModelDropdown');
  if(!(dd&&dd.classList.contains('open'))||_modelDropdownRepositionScheduled) return;
  _modelDropdownRepositionScheduled=true;
  requestAnimationFrame(()=>{
    _modelDropdownRepositionScheduled=false;
    const openDd=$('composerModelDropdown');
    if(openDd&&openDd.classList.contains('open')){
      _positionModelDropdown();
      // A rotation / keyboard-open can also re-wrap the scope note, so refresh
      // the sticky inset here too (same reason as the resize handler above).
      if(typeof _syncModelDropdownStickyInsets==='function') _syncModelDropdownStickyInsets(openDd);
    }
  });
}
if(window.visualViewport){
  window.visualViewport.addEventListener('resize',_repositionOpenModelDropdown);
  window.visualViewport.addEventListener('scroll',_repositionOpenModelDropdown);
}
