const WHATSAPP_MB = 64;
const ACTIVE = ['uploading', 'checking', 'queued', 'working'];

const $ = (id) => document.getElementById(id);
const drop = $('drop');
const list = $('list');
const limit = $('limit');
const side = $('side');

/** Rows on the page by job id, files still being sent from this page, and jobs removed here. */
const rows = new Map();
const uploads = new Map();
const discarded = new Set();
let jobs = [];

/* Settings */

for (const input of [limit, side]) {
  const saved = localStorage.getItem(input.id);
  if (saved) input.value = saved;
  if (!input.checkValidity()) input.value = input.defaultValue;
  input.addEventListener('input', () => {
    if (input.checkValidity()) localStorage.setItem(input.id, input.value);
    describeLimit();
  });
}
$('settings').addEventListener('submit', (event) => event.preventDefault());

function describeLimit() {
  const mb = Number(limit.value);
  const video = mb > WHATSAPP_MB
    ? `WhatsApp may refuse videos over ${WHATSAPP_MB} MB unless you send them as a Document.`
    : `WhatsApp takes videos up to ${WHATSAPP_MB} MB.`;
  $('limit-note').textContent = `${video} Images are measured along their longest side.`;
}
describeLimit();

/* Choosing files */

$('files').addEventListener('change', (event) => {
  add(event.target.files);
  event.target.value = '';
});
let dragDepth = 0;
addEventListener('dragenter', () => { dragDepth++; drop.classList.add('over'); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) letGo(); });
addEventListener('dragover', (event) => event.preventDefault());
addEventListener('drop', (event) => {
  event.preventDefault();
  letGo();
  add(event.dataTransfer.files);
});
function letGo() {
  dragDepth = 0;
  drop.classList.remove('over');
}

/* Sending files, one after another */

let sending = Promise.resolve();

function add(files) {
  if (!files.length) return;
  if (!$('settings').reportValidity()) return;
  notify('');
  const settings = { limitMb: limit.value, longestSide: side.value };
  for (const file of files) {
    const id = newId();
    const upload = { id, name: file.name, status: 'uploading', progress: 0, inputBytes: file.size, request: new XMLHttpRequest() };
    uploads.set(id, upload);
    sending = sending.then(() => send(upload, file, settings));
  }
  render();
}

/** crypto.randomUUID isn't available on phones here, because the connection isn't HTTPS. */
function newId() {
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

function send(upload, file, settings) {
  if (!uploads.has(upload.id)) return undefined;
  return new Promise((resolve) => {
    const { request } = upload;
    request.open('POST', `/api/jobs?${new URLSearchParams({ id: upload.id, name: file.name, ...settings })}`);
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.responseType = 'json';
    request.upload.onprogress = (event) => {
      upload.progress = event.loaded / event.total;
      render();
    };
    request.onloadend = () => {
      if (request.status === 201) {
        uploads.delete(upload.id);
        if (!jobs.some((job) => job.id === upload.id)) jobs.push(request.response);
      } else if (uploads.has(upload.id)) {
        upload.status = 'failed';
        upload.message = request.response?.message ?? 'The file couldn’t be sent. Check that Compressor is still running on your Mac.';
      }
      render();
      refresh();
      resolve();
    };
    request.send(file);
  });
}

/* Showing files */

function render() {
  // A file can briefly be in both lists, just as its upload finishes.
  const all = [...uploads.values(), ...jobs.filter((job) => !uploads.has(job.id) && !discarded.has(job.id))];
  const seen = new Set(all.map((job) => job.id));
  for (const [id, row] of rows) {
    if (!seen.has(id)) {
      row.remove();
      rows.delete(id);
    }
  }
  for (const job of all) {
    let row = rows.get(job.id);
    if (!row) {
      row = $('row').content.firstElementChild.cloneNode(true);
      rows.set(job.id, row);
      list.prepend(row);
    }
    update(row, job);
  }
}

function update(row, job) {
  const find = (name) => row.querySelector(`.${name}`);
  const previous = row.dataset.status;
  row.dataset.status = job.status;
  row.className = `file ${job.status}`;

  find('file-name').textContent = job.name;
  find('file-name').title = job.name;
  find('file-status').textContent = describe(job);
  find('file-message').textContent = job.message ?? '';
  find('file-message').hidden = !job.message;

  // While working, the bar fills up. When done, it shrinks to the new size.
  const share = job.status === 'done' ? Math.min(1, job.outputBytes / job.inputBytes)
    : job.status === 'working' ? job.progress : 0;
  const fill = find('bar-fill');
  if (job.status === 'done' && previous !== 'done' && previous !== undefined) {
    fill.style.transition = 'none';
    fill.style.transform = 'scaleX(1)';
    fill.getBoundingClientRect();
    fill.style.transition = '';
  }
  fill.style.transform = `scaleX(${share})`;

  const save = find('save');
  save.hidden = job.status !== 'done';
  if (job.status === 'done') {
    save.href = `/api/jobs/${job.id}/file`;
    save.setAttribute('aria-label', `Save ${job.outputName}`);
  }
  const proceed = find('continue');
  proceed.hidden = job.status !== 'needs-confirm';
  proceed.onclick = async () => {
    proceed.disabled = true;
    await act(`/api/jobs/${job.id}/continue`, 'POST');
    proceed.disabled = false;
  };

  const remove = find('remove');
  remove.textContent = ACTIVE.includes(job.status) ? 'Cancel' : 'Remove';
  remove.setAttribute('aria-label', `${remove.textContent} ${job.name}`);
  remove.onclick = () => discard(job);

  if (previous && previous !== job.status && ['done', 'kept', 'failed', 'needs-confirm'].includes(job.status)) {
    $('announce').textContent = `${job.name}: ${describe(job)}. ${job.message ?? ''}`;
  }
}

function describe(job) {
  const percent = `${Math.floor(job.progress * 100)}%`;
  switch (job.status) {
    case 'uploading': return job.progress ? `Copying ${percent}` : 'Waiting to copy';
    case 'checking': return 'Checking';
    case 'queued': return 'Waiting';
    case 'working': return job.progress ? `Compressing ${percent}` : 'Compressing';
    case 'needs-confirm': return size(job.inputBytes);
    case 'kept': return `${size(job.inputBytes)}, no change needed`;
    case 'done': return `${size(job.inputBytes)} to ${size(job.outputBytes)}, ${job.detail}`;
    default: return 'Didn’t work';
  }
}

function size(bytes) {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  const mb = bytes / 1_000_000;
  return mb < 1000 ? `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB` : `${(mb / 1000).toFixed(1)} GB`;
}

function discard(job) {
  // Keep keyboard users where they were, rather than back at the top of the page.
  const row = rows.get(job.id);
  const neighbour = row.nextElementSibling ?? row.previousElementSibling;
  const hadFocus = row.contains(document.activeElement);

  discarded.add(job.id);
  if (uploads.delete(job.id)) job.request.abort();
  render();
  if (hadFocus) (neighbour?.querySelector('.remove') ?? $('files')).focus();
  act(`/api/jobs/${job.id}`, 'DELETE');
}

/* Talking to the app */

async function act(path, method) {
  try {
    const response = await fetch(path, { method });
    if (!response.ok) throw new Error((await response.json()).message);
    notify('');
    return response.status === 204 ? undefined : await response.json();
  } catch (error) {
    notify(error instanceof TypeError ? 'Compressor isn’t answering. Check that it’s still running on your Mac.' : error.message);
    return undefined;
  } finally {
    refresh();
  }
}

function notify(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

let timer;
let latest = 0;
async function refresh() {
  clearTimeout(timer);
  const turn = ++latest;
  try {
    const response = await fetch('/api/jobs');
    const list = response.ok ? await response.json() : undefined;
    // Something newer has been asked for since, so this answer is out of date.
    if (turn !== latest) return;
    if (list) {
      jobs = list;
      render();
    }
  } catch {
    // The next try may work. Anything the person does will report the problem.
  }
  if (turn !== latest) return;
  clearTimeout(timer);
  timer = setTimeout(refresh, jobs.some((job) => ACTIVE.includes(job.status)) ? 400 : 3000);
}
refresh();

/* Phone access. The button is only useful on the Mac itself. */

const dialog = $('phone-dialog');
$('phone-button').hidden = !['localhost', '127.0.0.1'].includes(location.hostname);
$('phone-button').addEventListener('click', async () => {
  const link = await act('/api/phone', 'POST');
  if (!link) return;
  $('qr').innerHTML = link.qrSvg;
  $('phone-url').textContent = link.url;
  dialog.showModal();
});
$('phone-done').addEventListener('click', () => dialog.close());
$('phone-off').addEventListener('click', () => {
  dialog.close();
  act('/api/phone', 'DELETE');
});
