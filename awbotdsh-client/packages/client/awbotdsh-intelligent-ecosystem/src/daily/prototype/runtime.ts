/**
 * 原型运行时的共享片段：事件绑定、条件判断与动作执行。
 * 面板预览和导出的 HTML 内联同一份脚本，保证「所见即所得」与原型的点击行为一致。
 */
export const RUNTIME_SOURCE = String.raw`
(function(){
  'use strict';
  var data = window.__PROTO_ACTIONS__ || {pages:{}, nodes:{}};
  var vars = window.__PROTO_VARS__ || {};
  var EVENTS = ['click','dblclick','mouseenter','mouseleave','mousedown','mouseup','focus','blur','input','change','keydown','keyup','load','pageload'];

  function pageEl(id){ return document.querySelector('.proto-page[data-page-id="'+id+'"]'); }
  function nodeEl(id){ return document.querySelector('[data-node-id="'+id+'"]'); }
  function panelEl(id){ return document.querySelector('[data-panel-id="'+id+'"]'); }

  function evalCondition(cond){
    if(!cond) return true;
    var m = /^\s*([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*(==|!=|>=|<=|>|<)\s*(.+?)\s*$/.exec(cond);
    if(!m) return true;
    var name = m[1], op = m[2], rhs = m[3].replace(/^["']|["']$/g,'');
    var lhs = Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : (window[name] !== undefined ? String(window[name]) : '');
    var rn = Number(rhs), ln = Number(lhs);
    var numeric = rhs !== '' && isFinite(rn) && isFinite(ln);
    if(op==='==') return numeric ? ln===rn : lhs===rhs;
    if(op==='!=') return numeric ? ln!==rn : lhs!==rhs;
    if(!numeric) return false;
    if(op==='>') return ln>rn;
    if(op==='<') return ln<rn;
    if(op==='>=') return ln>=rn;
    if(op==='<=') return ln<=rn;
    return true;
  }

  function applyPanelState(panelId, stateId){
    var panel = panelEl(panelId); if(!panel) return;
    var states = Array.prototype.slice.call(panel.querySelectorAll('[data-panel-state]')).filter(function(el){ return el.parentNode===panel; });
    if(!states.length) return;
    var target = null;
    if(stateId==='next' || stateId==='prev'){
      var visible = states.filter(function(el){ return el.hidden===false; });
      var current = visible.length ? visible[visible.length-1] : states[0];
      var i = Math.max(0, states.indexOf(current));
      target = states[stateId==='next' ? (i+1)%states.length : (i-1+states.length)%states.length];
    } else if(stateId==='first' || stateId==='' || stateId===undefined){ target = states[0]; }
    else if(stateId==='last'){ target = states[states.length-1]; }
    else { target = states.find(function(el){ return el.getAttribute('data-panel-state')===stateId; }); }
    if(target){ states.forEach(function(el){ el.hidden = el!==target; }); }
  }

  function showPage(id){
    var target = pageEl(id); if(!target) return;
    document.querySelectorAll('.proto-page').forEach(function(el){ el.style.display = el===target ? '' : 'none'; });
    document.querySelectorAll('#proto-bar [data-page-target]').forEach(function(btn){ btn.classList.toggle('active', btn.getAttribute('data-page-target')===id); });
    run((data.pages[id]||[]));
  }

  function run(list){
    (list||[]).forEach(function(action){
      if(!action) return;
      if(!evalCondition(action.condition)) return;
      switch(action.type){
        case 'navigate': if(action.pageId) showPage(action.pageId); break;
        case 'openLink': if(action.url){ if(action.target==='_blank') window.open(action.url,'_blank','noopener'); else window.location.href=action.url; } break;
        case 'show': case 'hide': case 'toggle':
          (action.targetIds||[]).forEach(function(id){ var el=nodeEl(id); if(!el) return; el.hidden = action.type==='show' ? false : action.type==='hide' ? true : !el.hidden; });
          break;
        case 'setPanelState': applyPanelState(action.panelId, action.stateId); break;
        case 'setText':
          (action.targetIds||[]).forEach(function(id){ var el=nodeEl(id); var txt = el && el.querySelector('.txt'); if(txt) txt.textContent = action.text || ''; else if(el) el.textContent = action.text || ''; });
          break;
        case 'moveBy':
          (action.targetIds||[]).forEach(function(id){ var el=nodeEl(id); if(!el) return; var x=(parseFloat(el.style.left)||0)+(action.dx||0); var y=(parseFloat(el.style.top)||0)+(action.dy||0); el.style.left=x+'px'; el.style.top=y+'px'; });
          break;
        case 'setVariable': if(action.variable){ vars[action.variable] = action.value; } break;
      }
    });
  }

  document.addEventListener('click', function(event){
    var tab = event.target.closest && event.target.closest('#proto-bar [data-page-target]');
    if(tab){ showPage(tab.getAttribute('data-page-target')); return; }
  });

  EVENTS.forEach(function(evt){
    var domEvent = evt==='pageload' ? 'DOMContentLoaded' : evt;
    document.addEventListener(domEvent, function(event){
      var el = event.target.closest ? event.target.closest('[data-node-id],[data-ix-page-actions]') : null;
      if(!el) return;
      var id = el.getAttribute('data-node-id');
      var list = id ? (data.nodes[id]||[]) : (data.pageActions||[]);
      var matched = (list||[]).filter(function(a){ return a && a.event===evt; });
      if(matched.length){ event.preventDefault(); run(matched); }
    }, evt==='mouseenter' || evt==='mouseleave' || evt==='focus' || evt==='blur');
  });

  var initial = window.__PROTO_INITIAL__ || null;
  if(initial) showPage(initial);
})();
`
