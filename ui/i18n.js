import { translations } from './language-data.js';

export const languages=Object.freeze({
  ru:'Русский', en:'English', ja:'日本語', 'zh-CN':'简体中文', es:'Español',
});
const key='kadr-language';
let current='ru', column=-1;
export const language=()=>current;
export function selectLanguage(value) {
  if(typeof value!=='string' || !Object.hasOwn(languages,value)) return false;
  current=value;
  column=Object.keys(languages).indexOf(current)-1;
  if(typeof document!=='undefined') document.documentElement.lang=current;
  return true;
}
export function saveLanguage(value) {
  if(!Object.hasOwn(languages,value))throw Error('Unknown language');
  localStorage.setItem(key,value);
}
export function kText(value) {
  if(column<0 || typeof value!=='string')return value;
  const source=value.trim();
  if(!Object.hasOwn(translations,source))return value;
  const localized=translations[source][column];
  return localized ? value.replace(source,()=>localized) : value;
}

// Only the literal parts form a key. Names, file paths and chat messages
// never go through the dictionary, even if they look like interface text.
export function kFmt(strings,...args) {
  const pattern=strings.reduce((a,b,i)=>a+'{'+(i-1)+'}'+b);
  return kText(pattern).replace(/\{(\d+)\}/g,(token,index)=>index<args.length?String(args[index]):token);
}

// Only called on our static HTML, before user data is attached.
export function translateMarkup(root) {
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let text;
  while((text=walker.nextNode())) {
    if(text.parentElement?.matches('script,style,title'))continue;
    text.nodeValue=kText(text.nodeValue);
  }
  for(const node of root.querySelectorAll('[title],[aria-label],[alt],[placeholder],[data-label]')){
    for(const name of ['title','aria-label','alt','placeholder','data-label'])
      if(node.hasAttribute(name))node.setAttribute(name,kText(node.getAttribute(name)));
  }
}

if(typeof document!=='undefined'){
  try {
    selectLanguage(location.protocol==='file:' ? new URLSearchParams(location.search).get('lang') : localStorage.getItem(key));
  } catch { /* Russian stays available if the profile is read-only. */ }
}
