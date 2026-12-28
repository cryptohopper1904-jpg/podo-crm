import { PWA_COLORS } from "./pwa/app-meta";
import { bfcacheScript } from "./public-site";

/** Setzt das Theme vor dem ersten Paint (kein Aufblitzen). Gespeichert in localStorage, sonst Systemeinstellung. */
// bfcacheScript: „Zurück“ aus dem Browser-Zwischenspeicher lädt neu, sobald das Dokument eine App-Seite gezeigt hat (src/lib/public-site.ts)
// theme-color: eigenes <meta> vorn im <head> (die erste passende gewinnt) folgt dem gewählten Theme (Statusleiste der App).
// beforeinstallprompt: früh merken, falls es vor dem Hydrieren kommt (src/components/pwa/install-store.ts).
export const themeScript = `${bfcacheScript()}addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__podoBip=e});(function(){var r=document.documentElement;try{var t=localStorage.getItem('podo-theme');if(t!=='light'&&t!=='dark'){t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}r.dataset.theme=t}catch(e){r.dataset.theme='light'}try{var m=document.createElement('meta');m.name='theme-color';var s=function(){m.content=r.dataset.theme==='dark'?'${PWA_COLORS.themeDark}':'${PWA_COLORS.themeLight}'};s();document.head.insertBefore(m,document.head.firstChild);new MutationObserver(s).observe(r,{attributes:true,attributeFilter:['data-theme']})}catch(e){}})()`;
