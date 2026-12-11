// Adding, confirming and editing transactions (all as bottom sheets).
import { h, icon, openSheet, toast, CATEGORY, TYPE, formatRupiah, confirmDialog, haptic } from '../ui.js';
import { parseText, toDraft } from '../parser.js';
import { store, subscribe } from '../store.js';
import { transactionForm } from './form.js';

function blankDraft() {
  const acc = store.cash || store.accounts[0];
  return {
    amount: null, type: 'expense', account_id: acc ? acc.id : null, dest_account_id: null, category: null, note: '',
    date: new Date().toISOString(), source: 'manual', reference_number: null, uncertain: [], guessed_category: null,
  };
}

/** Parses free text (typed, dictated, pasted OCR) into a draft. */
export function draftFromText(text, source) {
  const ctx = store.parsingContext();
  const parsed = parseText(text, ctx, source === 'screenshot' ? 'screenshot' : source === 'voice' ? 'voice' : undefined);
  const src = source || (parsed.kind === 'receipt' ? 'screenshot' : 'manual');
  return toDraft(parsed, src, ctx);
}

export function openConfirm(draft, { title = 'Cek & simpan', sourceText, inboxId } = {}) {
  return openSheet(title, (close) => transactionForm(draft, {
    sourceText,
    autofocusAmount: true,
    onSave: (d) => {
      if (inboxId) store.resolveInbox(inboxId, d);
      else store.addTransaction(d);
      toast('Tersimpan ✓', 'ok');
      close('saved');
    },
  }).el);
}

export function openManual() {
  const d = blankDraft();
  d.uncertain = [];
  return openConfirm(d, { title: 'Catat manual' });
}

export function openEdit(tx) {
  const draft = {
    amount: tx.amount, type: tx.type, account_id: tx.account_id, dest_account_id: tx.dest_account_id,
    category: tx.category, note: tx.note || '', date: tx.date, source: tx.source, reference_number: tx.reference_number,
    uncertain: [], guessed_category: tx.category,
  };
  return openSheet('Ubah transaksi', (close) => transactionForm(draft, {
    saveLabel: 'Simpan perubahan',
    excludeId: tx.id,
    onSave: (d) => {
      store.updateTransaction(tx.id, d);
      toast('Diperbarui ✓', 'ok');
      close('saved');
    },
    onDelete: async () => {
      if (!(await confirmDialog(`Hapus ${formatRupiah(tx.amount)}${tx.note ? ' · ' + tx.note : ''}?`))) return;
      store.deleteTransaction(tx.id);
      toast('Dihapus');
      close('deleted');
    },
  }).el);
}

export function openInboxItem(item) {
  const fresh = draftFromText(item.text, item.source);
  // Keep what the capture endpoint found if re-parsing finds less (e.g. accounts changed since).
  const saved = item.draft || {};
  const draft = { ...saved, ...Object.fromEntries(Object.entries(fresh).filter(([, v]) => v !== null && v !== '')) };
  draft.uncertain = fresh.uncertain;
  if (fresh.uncertain.includes('date') && saved.date) draft.date = saved.date; // capture time beats "now"
  return openConfirm(draft, { title: 'Perlu dicek', sourceText: item.text, inboxId: item.id });
}

export function openInboxList() {
  let unsub = null;
  return openSheet('Perlu dicek', (close) => {
    const list = h('div.inbox-list');
    const render = () => {
      if (!store.inbox.length) { close(); return; }
      list.replaceChildren(...store.inbox.map((item) => h('div.inbox-item',
        h('button.inbox-open', { type: 'button', onclick: () => openInboxItem(item) },
          h('strong', item.draft && item.draft.amount ? formatRupiah(item.draft.amount) : 'Nominal belum terbaca'),
          h('span.muted', (item.reason || 'Perlu dicek') + ' · ' + new Date(item.created_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })),
          h('span.preview', item.text.split('\n').slice(0, 4).join(' · '))),
        h('button.icon-btn', { type: 'button', 'aria-label': 'Buang', onclick: async () => {
          if (!(await confirmDialog('Buang item ini?', { ok: 'Buang' }))) return;
          store.discardInbox(item.id);
        } }, icon('trash', 18)))));
    };
    render();
    unsub = subscribe(render);
    return list;
  }, { onClose: () => { if (unsub) unsub(); } });
}

// ---------------------------------------------------------------- write / dictate

const EXAMPLES = ['kopi 25rb', 'parkir 5 ribu', 'makan siang 45k pakai BCA', 'gajian 8 juta ke BCA', 'tarik tunai 500rb dari Mandiri'];

function previewText(d) {
  if (!d.amount) return 'Nominal belum terbaca';
  const acc = store.account(d.account_id);
  const parts = [formatRupiah(d.amount), d.type === 'expense' ? CATEGORY[d.category || 'others'].label : TYPE[d.type]];
  if (acc) parts.push(acc.name + (d.type === 'transfer' && store.account(d.dest_account_id) ? ' → ' + store.account(d.dest_account_id).name : ''));
  return parts.join(' · ');
}

export function openWrite(initialText = '') {
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let listening = false;
  let lang = 'id-ID';
  let usedVoice = false;

  const sheet = openSheet('Tulis atau ucapkan', (close) => {
    const input = h('textarea.big-text', {
      rows: 3, placeholder: 'contoh: kopi 25rb pakai BCA', 'aria-label': 'Transaksi', maxlength: 2000,
      oninput: () => updatePreview(),
    });
    input.value = initialText;
    const preview = h('p.preview-line');
    const next = h('button.btn.primary', { type: 'button', onclick: () => go() }, 'Lanjut');
    const micBtn = Speech ? h('button.mic', { type: 'button', 'aria-label': 'Dikte', onclick: () => toggleMic() }, icon('mic', 26)) : null;
    const langBtn = Speech ? h('button.chip.small', { type: 'button', onclick: () => { lang = lang === 'id-ID' ? 'en-US' : 'id-ID'; langBtn.textContent = lang === 'id-ID' ? 'ID' : 'EN'; } }, 'ID') : null;
    const status = h('p.muted.small', Speech ? 'Ketuk mikrofon lalu bicara.' : 'Tip: tekan 🎤 di keyboard untuk dikte.');

    function updatePreview() {
      const t = input.value.trim();
      preview.textContent = t ? previewText(draftFromText(t, usedVoice ? 'voice' : undefined)) : '';
      next.disabled = !t;
    }
    function go() {
      const t = input.value.trim();
      if (!t) return;
      stopMic();
      const d = draftFromText(t, usedVoice ? 'voice' : undefined);
      close('next');
      openConfirm(d, { sourceText: t.includes('\n') ? t : undefined });
    }
    function stopMic() {
      if (recognition && listening) { try { recognition.stop(); } catch { /* already stopped */ } }
    }
    function toggleMic() {
      if (listening) { stopMic(); return; }
      try {
        recognition = new Speech();
        recognition.lang = lang;
        recognition.interimResults = true;
        recognition.continuous = false;
        const base = input.value ? input.value.trimEnd() + ' ' : '';
        recognition.onresult = (e) => {
          let text = '';
          for (let i = 0; i < e.results.length; i += 1) text += e.results[i][0].transcript;
          input.value = base + text;
          usedVoice = true;
          updatePreview();
        };
        recognition.onerror = (e) => {
          status.textContent = e.error === 'not-allowed' ? 'Izin mikrofon ditolak. Pakai 🎤 di keyboard.' : 'Tidak terdengar, coba lagi.';
        };
        recognition.onend = () => { listening = false; micBtn.classList.remove('on'); };
        recognition.start();
        listening = true;
        micBtn.classList.add('on');
        status.textContent = 'Mendengarkan…';
        haptic();
      } catch {
        status.textContent = 'Dikte tidak tersedia. Pakai 🎤 di keyboard.';
      }
    }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !input.value.includes('\n')) { e.preventDefault(); go(); } });
    setTimeout(() => { input.focus(); updatePreview(); }, 250);
    return h('div.write',
      input,
      h('div.write-tools', micBtn, langBtn, status),
      preview,
      h('div.examples', EXAMPLES.map((ex) => h('button.chip.small', { type: 'button', onclick: () => { input.value = ex; updatePreview(); } }, ex))),
      next);
  }, { onClose: () => { if (recognition && listening) { try { recognition.abort(); } catch { /* ignore */ } } } });
  return sheet;
}

/** Reads text from the clipboard (e.g. Live Text copied from a receipt photo). */
export async function pasteFromClipboard() {
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch {
    openWrite('');
    toast('Tempel teks di kotak ini');
    return;
  }
  text = (text || '').trim();
  if (!text) { toast('Papan klip kosong'); return; }
  const d = draftFromText(text);
  openConfirm(d, { sourceText: text });
}
