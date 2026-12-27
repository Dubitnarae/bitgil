/**
 * 원격 지원 화면용 연결 스크립트: 개발자 브라우저에서 빛길 화면을 그대로 보여 주되 조작은 보내지 않는다.
 * 무료 임시 터널은 실시간 보내기(SSE)가 안 되어 0.5초마다 읽는다. 열쇠는 주소 # 뒤에 있어 서버 기록에 남지 않는다.
 */
export const SUPPORT_BRIDGE = `(function(){
var k=location.hash.slice(1)||sessionStorage.getItem('bitgil-key')||'';
sessionStorage.setItem('bitgil-key',k);history.replaceState(null,'',location.pathname);
localStorage.setItem('bitgil-guide-seen','1');
var subs={state:[],show:[]},last={},rev=-1,bad=0,box=null,hide=0;
function note(t,stay){if(!box){box=document.createElement('div');box.className='phone-note';(document.body||document.documentElement).appendChild(box)}
  box.textContent=t;box.style.display='';clearTimeout(hide);if(!stay)hide=setTimeout(function(){box.style.display='none'},2500)}
function ask(path,body){return fetch(path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+k},body:body&&JSON.stringify(body)}).then(function(r){return r.json().catch(function(){throw new Error('연결이 끊겼습니다')}).then(function(j){if(!r.ok)throw new Error(j.error);return j})})}
function tell(n,v){last[n]=v;subs[n].forEach(function(cb){cb(v)})}
function poll(){return ask('/live?rev='+rev).then(function(j){if(bad>2)note('다시 연결됨');bad=0;if(j.show){rev=j.rev;tell('show',j.show)}tell('state',j.state)},
  function(){if(++bad>2)note('지원이 끝났거나 인터넷이 끊겼습니다',true)}).then(function(){setTimeout(poll,500)})}
var first=poll();
function on(n){return function(cb){subs[n].push(cb);return function(){subs[n]=subs[n].filter(function(x){return x!==cb})}}}
function no(){note('원격 지원은 보기만 됩니다. 바꿀 것은 제안으로 보내세요')}
var b={supportView:true,onState:on('state'),onShow:on('show'),send:no,
getShow:function(){return first.then(function(){return last.show})},getState:function(){return first.then(function(){return last.state})},
listPorts:function(){return Promise.resolve([])},backupList:function(){return Promise.resolve([])},udmxDriverState:function(){return Promise.reject(new Error('원격'))},
supportSay:function(t){return ask('/support',{tool:'say',input:{text:t}}).then(function(){return ''},function(e){return e.message})}};
['unlock','setPin','pinEnabled'].forEach(function(n){b[n]=function(){no();return Promise.resolve(false)}});
['lock','udmxInstallDriver','xhdImport','xhdExport','showExport','showImport','backupRestore','startSupport','stopSupport','supportUrl','supportAnswer','supportSave','closeAnswer'].forEach(function(n){b[n]=function(){no();return Promise.resolve('')}});
window.bitgil=b;
})()`
