import { LIGHT_QUERY, THEME_KEY } from '@/lib/theme';

/**
 * 防闪白脚本：无 UI，只负责在首帧绘制前把 data-theme 写到 <html>。
 *
 * 要点：
 *  - 同步内联、阻塞解析执行 → 页面元素出现时配色已经正确，不会先白后黑（或先黑后白）。
 *  - 服务端已按账号主题渲染（data-theme-source="server"）时以它为准：只把值镜像进
 *    localStorage，不读本地、不跟系统媒体查询 —— 跨设备时不会先错一下再纠正。
 *  - 否则读 localStorage `janet.theme`；非 light/dark 一律按 system 处理。
 *  - system 时看 prefers-color-scheme，并挂 change 监听，只在此后仍为 system 时才跟随。
 *  - 全程 try/catch：localStorage 被禁用（隐私模式/沙箱）也不影响页面渲染。
 *  - 零依赖、零 import 运行时，体积约 0.6KB。
 */
const KEY = JSON.stringify(THEME_KEY);
const QUERY = JSON.stringify(LIGHT_QUERY);

const SCRIPT = `(function(){try{
var K=${KEY},Q=${QUERY},r=document.documentElement;
if(r.dataset.themeSource==='server'){
var st=r.dataset.theme==='light'?'light':'dark';
r.dataset.theme=st;r.style.colorScheme=st;
try{localStorage.setItem(K,st);}catch(e){}
return;
}
var s=localStorage.getItem(K);
var t=(s==='light'||s==='dark')?s:(window.matchMedia&&window.matchMedia(Q).matches?'light':'dark');
r.dataset.theme=t;r.style.colorScheme=t;
var m=window.matchMedia&&window.matchMedia(Q);
if(m&&m.addEventListener){m.addEventListener('change',function(){try{
var v=localStorage.getItem(K);
if(v==='light'||v==='dark')return;
var n=m.matches?'light':'dark';
r.dataset.theme=n;r.style.colorScheme=n;
}catch(e){}});}
}catch(e){}})();`;

export function ThemeScript() {
  return <script id="janet-theme-init" dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
