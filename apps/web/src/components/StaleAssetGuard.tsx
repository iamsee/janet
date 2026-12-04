/**
 * 静态资源自愈脚本（无 UI）。
 *
 * 为什么需要：部署会替换 `.next`，如果服务进程没有同时重启（或用户停在旧标签页），
 * 浏览器手里的 HTML 会指向已经被删掉的 `/_next/static/**` 文件。代价不是 404，
 * 而是 Next 的静态处理器返回 **400**，表现是：
 *   - CSS 没加载 → 整页无样式（最容易被当成"样式全错"）
 *   - 子路由 chunk 没加载 → `ChunkLoadError` + "Application error"
 *
 * 处理：检测到 `_next/static` 资源加载失败（link/script 的 error、ChunkLoadError、
 * 或 load 后样式表 `sheet` 为空）就整页重载一次，拿到与新构建匹配的 HTML。
 * 30 秒内只自愈一次 —— 真坏了也不会无限刷新。
 *
 * 同步内联、零依赖，放在 <body> 最前，尽早挂上捕获阶段监听。
 */
const SCRIPT = `(function(){try{
var K='janet.asset.reload';
function reload(){
try{
var last=Number(sessionStorage.getItem(K)||0);
if(Date.now()-last<30000)return;
sessionStorage.setItem(K,String(Date.now()));
}catch(e){}
try{location.reload();}catch(e){}
}
window.addEventListener('error',function(e){
var t=e&&e.target;if(!t)return;
var url=''+(t.href||t.src||'');
if(url.indexOf('/_next/static/')!==-1&&(t.tagName==='LINK'||t.tagName==='SCRIPT'))reload();
},true);
window.addEventListener('unhandledrejection',function(e){
var r=e&&e.reason;
var m=''+(r&&(r.message||r.name||r)||'');
if(/ChunkLoadError|Loading chunk [^ ]* failed|Failed to fetch dynamically imported module/i.test(m))reload();
});
window.addEventListener('load',function(){
var links=document.querySelectorAll('link[rel="stylesheet"]');
for(var i=0;i<links.length;i++){
var l=links[i];
if(l.href&&l.href.indexOf(location.origin)===0&&!l.sheet){reload();return;}
}
});
}catch(e){}})();`;

export function StaleAssetGuard() {
  return (
    <script
      id="janet-asset-guard"
      // 必须早于页面内容执行：样式表失败事件可能在 React 挂载之前就已经派发
      dangerouslySetInnerHTML={{ __html: SCRIPT }}
    />
  );
}
