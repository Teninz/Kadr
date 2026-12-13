import { kText, language } from './i18n.js';
import { legalDocs } from './legal-text.js';

export const legalRevision = '2026-12-13.1';
export const agreementKey = 'kadr-agreement';
const chatKey = 'kadr-native-chat-network';
export const allowNativeChat = () => localStorage.getItem(chatKey) === 'on';
export const updateChecks = () => localStorage.getItem('kadr-check-updates') !== 'off';
export function savePrivacy({updates, nativeChat}) {
  localStorage.setItem('kadr-check-updates', updates ? 'on' : 'off');
  const changed = allowNativeChat() !== nativeChat;
  localStorage.setItem(chatKey, nativeChat ? 'on' : 'off');
  if (changed) window.dispatchEvent(new Event('kadr:chat-permission'));
}
export function accepted() {
  try { return JSON.parse(localStorage.getItem(agreementKey))?.revision === legalRevision; }
  catch { return false; }
}
export function acceptTerms() {
  localStorage.setItem(agreementKey, JSON.stringify({revision:legalRevision, at:new Date().toISOString()}));
}
const make = (tag, cls, text = '') => Object.assign(document.createElement(tag), {className:cls, textContent:text});
export function legalButton(label, run) {
  return Object.assign(make('button','legal-link',label), {type:'button', onclick:run});
}

// Only the small Markdown subset used in the bundled documents is supported.
// External links stay inert until explicitly copied by the reader.
function inline(target, text, navigate, status) {
  const pattern = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    target.append(text.slice(start, match.index));
    const [,bold,code,label,url] = match;
    if (url) {
      const id = url.replace(/\.md$/, '');
      if (Object.hasOwn(legalDocs,id)) target.append(legalButton(label, () => navigate(id)));
      else {
        const address = url.replace(/^mailto:/,'');
        const link = legalButton(label + ' ⧉', async () => {
          try { await navigator.clipboard.writeText(address); status.textContent = kText('Скопировано · ') + address; }
          catch { status.textContent = address; }
        });
        link.title = kText('Скопировать адрес · ') + address;
        link.setAttribute('aria-label', label + kText(' · скопировать адрес'));
        target.append(link);
      }
    } else target.append(make(bold ? 'strong' : 'code','',bold || code));
    start = match.index + match[0].length;
  }
  target.append(text.slice(start));
}
function documentBody(body, navigate, status) {
  const article = make('article','legal-body');
  article.tabIndex = 0;
  let list;
  let table;
  for (const line of body.split('\n')) {
    if (!line) { list = table = null; continue; }
    if (line.startsWith('|')) {
      if (line.startsWith('| ---')) continue;
      const tag = table ? 'td' : 'th';
      if (!table) { table = make('table',''); article.append(table); }
      const row = table.insertRow();
      for (const text of line.slice(1,-1).split('|')) {
        const cell = make(tag,'');
        inline(cell,text.trim(),navigate,status);
        row.append(cell);
      }
      continue;
    }
    const marker = line.match(/^(-|\d+\.) /);
    if (marker && !list) { list = make(marker[1] === '-' ? 'ul' : 'ol',''); article.append(list); }
    const block = make(marker ? 'li' : line.startsWith('# ') ? 'h3' : line.startsWith('## ') ? 'h4' : 'p','');
    inline(block,line.replace(/^(?:#{1,2}|-|\d+\.) /,''),navigate,status);
    (marker ? list : article).append(block);
  }
  return article;
}
export function readDocument(id = 'PRIVACY') {
  const dialog = make('dialog','legal-reader');
  const header = make('div','legal-toolbar');
  const nav = make('nav','legal-nav');
  const status = make('div','legal-status');
  status.setAttribute('role','status');
  const close = legalButton(kText('Закрыть ×'), () => dialog.close());
  header.append(make('strong','',kText('КАДР · Документы')),close);
  function navigate(current) {
    dialog.setAttribute('aria-label',kText(legalDocs[current].label));
    status.textContent = kText('Значок ⧉ копирует адрес ссылки. Документы доступны без интернета.');
    for (const item of nav.children) item.setAttribute('aria-pressed', item.dataset.doc === current);
    const body = documentBody(legalDocs[current].body,navigate,status);
    dialog.replaceChildren(header,nav,body,status);
    if (dialog.open) body.focus();
  }
  for (const [key,doc] of Object.entries(legalDocs)) {
    const item = legalButton(kText(doc.label),() => navigate(key));
    item.dataset.doc = key;
    nav.append(item);
  }
  navigate(id);
  dialog.addEventListener('close', () => dialog.remove(), {once:true});
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector('article').focus();
}
export function legalLinks() {
  const links = make('div','legal-links');
  if(language()!=='ru') links.append(make('small','document-locale',kText('Документы на русском языке')));
  for (const [id,doc] of Object.entries(legalDocs)) {
    const link = legalButton(kText(doc.label),() => readDocument(id));
    link.dataset.doc = id;
    links.append(link);
  }
  return links;
}
