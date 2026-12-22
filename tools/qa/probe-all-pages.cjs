/**
 * probe-all-pages.cjs —— 遍历所有游戏页，探测存活状态与骨架，定位卡死页
 * 用法：node tools/qa/probe-all-pages.cjs
 */
'use strict';
const WebSocket = require('ws'), http = require('http');
const EXPR = `(function(){
  var MF=window.MF, pose=MF&&MF.App&&MF.App.pose, g=MF&&MF.App&&MF.App.game;
  var L=pose&&pose.lastLandmarks;
  return {url:location.href, screen:(document.querySelector('.screen.active')||{}).id||null,
    state:g?g.state:null, score:g?g.score:null,
    poseRunning:pose?!!pose.running:null, lm:L?L.length:0,
    hasStream:!!(document.querySelector('video')&&document.querySelector('video').srcObject)};
})()`;
function list() { return new Promise((r,j)=>{http.get({host:'127.0.0.1',port:19222,path:'/json/list'},x=>{let d='';x.on('data',c=>d+=c);x.on('end',()=>r(JSON.parse(d)));}).on('error',j);}); }
function ev(u,e,ms){return new Promise(r=>{const w=new WebSocket(u,{perMessageDeflate:false,maxPayload:512*1024});const t=setTimeout(()=>{try{w.close()}catch(x){};r('TIMEOUT')},ms||6000);w.on('open',()=>w.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:e,returnByValue:true}})));w.on('message',m=>{let k;try{k=JSON.parse(m)}catch(x){return}if(k.id===1){clearTimeout(t);try{w.close()}catch(x){};r(k.result&&k.result.result?k.result.result.value:(k.result||k))}});w.on('error',()=>{clearTimeout(t);r('WS_ERR')});});}
(async()=>{
  const ts=(await list()).filter(t=>t.type==='page'&&/8443/.test(t.url||''));
  for(const t of ts){
    const s=await ev(t.webSocketDebuggerUrl,EXPR,6000);
    console.log(t.id, JSON.stringify(s));
  }
})().catch(e=>{console.error('ERR',e.message);process.exit(1)});
