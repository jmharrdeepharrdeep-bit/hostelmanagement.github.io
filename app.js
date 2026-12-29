import { store, isDemo } from './store.js';
import { initAssistant, greet } from './assistant.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const date = t => t ? new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const today = () => new Date().toLocaleDateString('en-CA'); // local YYYY-MM-DD

const state = { user: null, users: [], rooms: [], complaints: [], leaves: [], notices: [] };
let stops = [], route = '', search = '';
const isAdmin = () => state.user?.role === 'admin';

/* ---------- helpers ---------- */
function toast(message, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`; el.textContent = message;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3500);
}
async function run(task, success) {
  try { await task(); if (success) toast(success); return true; }
  catch (e) { console.error(e); toast(e.message.replace('Firebase: ', ''), 'error'); return false; }
}
const tone = s => ({ Resolved: 'ok', Approved: 'ok', Available: 'ok', Rejected: 'bad', Full: 'bad', Urgent: 'bad', Open: 'warn', Pending: 'warn', Important: 'warn', Maintenance: 'warn' }[s] || '');
const badge = s => `<span class="badge ${tone(s)}">${esc(s)}</span>`;
const empty = text => `<div class="card muted">${text}</div>`;
const btn = (label, action, id, cls = '') => `<button class="btn small ${cls}" data-action="${action}" data-id="${esc(id)}">${label}</button>`;
const newest = rows => [...rows].sort((a, b) => b.createdAt - a.createdAt);

/* field: [name, label, type, options or default] */
function field([name, label, type = 'text', extra = '']) {
  if (type === 'select') return `<label>${label}<select name="${name}">${extra.map(o => {
    const [v, t] = Array.isArray(o) ? o : [o, o];
    return `<option value="${esc(v)}">${esc(t)}</option>`; }).join('')}</select></label>`;
  if (type === 'textarea') return `<label>${label}<textarea name="${name}" rows="3" required maxlength="1000">${esc(extra)}</textarea></label>`;
  return `<label>${label}<input name="${name}" type="${type}" value="${esc(extra)}" required ${type === 'number' ? 'min="1" max="12"' : 'maxlength="100"'}></label>`;
}
function openForm(title, fields, onSubmit) {
  const m = $('#modal');
  m.innerHTML = `<h2>${title}</h2><form>${fields.map(field).join('')}
    <div class="actions"><button class="btn primary">Save</button><button type="button" class="btn" data-close>Cancel</button></div></form>`;
  m.querySelector('[data-close]').onclick = () => m.close();
  m.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const values = Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, v.trim()]));
    const submit = e.target.querySelector('.primary');
    submit.disabled = true;
    if (await run(() => onSubmit(values), 'Saved')) m.close(); else submit.disabled = false;
  };
  m.showModal();
}

/* ---------- pages ---------- */
const stat = (n, label, href) => `<a class="card stat" href="#${href}"><b data-count="${n}">${n}</b>${label}</a>`;
const roomStatus = r => r.status === 'maintenance' ? 'Maintenance' : r.occupants.length >= r.capacity ? 'Full' : 'Available';

function roomCard(r, admin) {
  return `<article class="card"><div class="head"><h2>Room ${esc(r.number)}</h2>${badge(roomStatus(r))}</div>
    <p class="muted">Floor ${esc(r.floor)} · ${esc(r.type)}</p>
    <div class="bar"><i style="width:${Math.min(100, r.occupants.length / r.capacity * 100)}%"></i></div>
    <p>${r.occupants.length} / ${r.capacity} beds occupied</p>
    <p class="muted">${r.occupants.map(o => esc(o.name)).join(', ') || 'No occupants'}</p>
    ${admin ? `<div class="actions">${btn(r.status === 'active' ? 'Set maintenance' : 'Set active', 'toggle-room', r.id)}${btn('Delete', 'delete-room', r.id, 'danger')}</div>` : ''}</article>`;
}
function complaintCard(c) {
  return `<article class="card"><div class="head"><h2>${esc(c.title)}</h2>${badge(c.status)}</div>
    <p class="muted">${esc(c.category)} · ${esc(c.priority)} priority · ${date(c.createdAt)}${isAdmin() ? ` · ${esc(c.name)} (Room ${esc(c.room || '-')})` : ''}</p>
    <p>${esc(c.description)}</p>${c.reply ? `<p><b>Admin:</b> ${esc(c.reply)}</p>` : ''}
    ${isAdmin() ? `<div class="actions">${btn('Update status', 'edit-complaint', c.id)}</div>` : ''}</article>`;
}
function leaveCard(l) {
  return `<article class="card"><div class="head"><h2>${esc(l.type)} leave</h2>${badge(l.status)}</div>
    <p class="muted">${date(l.from)} → ${date(l.to)}${isAdmin() ? ` · ${esc(l.name)} (Room ${esc(l.room || '-')})` : ''}</p>
    <p>${esc(l.reason)}</p>${l.remark ? `<p><b>Admin:</b> ${esc(l.remark)}</p>` : ''}
    ${isAdmin() && l.status === 'Pending' ? `<div class="actions">${btn('Approve', 'approve-leave', l.id)}${btn('Reject', 'reject-leave', l.id, 'danger')}</div>` : ''}</article>`;
}
function noticeCard(n) {
  return `<article class="card"><div class="head"><h2>📌 ${esc(n.title)}</h2>${badge(n.priority)}</div>
    <p>${esc(n.body)}</p><p class="muted">${esc(n.author)} · ${date(n.createdAt)}</p>
    ${isAdmin() ? `<div class="actions">${btn('Delete', 'delete-notice', n.id, 'danger')}</div>` : ''}</article>`;
}
const list = (rows, card, none) => rows.length ? `<div class="grid">${rows.map(card).join('')}</div>` : empty(none);

const pages = {
  dashboard: ['📊', 'Dashboard', () => {
    const u = state.user;
    const open = state.complaints.filter(c => c.status !== 'Resolved').length;
    const pending = state.leaves.filter(l => l.status === 'Pending').length;
    const notices = newest(state.notices).slice(0, 3);
    if (isAdmin()) {
      const beds = state.rooms.filter(r => r.status === 'active').reduce((s, r) => s + Math.max(0, r.capacity - r.occupants.length), 0);
      return `<div class="grid stats">${stat(state.users.filter(x => x.role === 'student').length, 'Students', 'students')}${stat(beds, 'Vacant beds', 'rooms')}${stat(open, 'Unresolved complaints', 'complaints')}${stat(pending, 'Pending leaves', 'leaves')}</div>
        <h2>Recent complaints</h2>${list(newest(state.complaints).slice(0, 3), complaintCard, 'No complaints yet.')}`;
    }
    const room = state.rooms.find(r => r.id === u.roomId);
    return `<div class="card" style="margin-bottom:1rem"><h2>Hello, ${esc(u.name)} 👋</h2><p class="muted">Here is what is happening today.</p></div>
      <div class="grid stats">${stat(room ? esc(room.number) : '—', 'My room', 'rooms')}${stat(open, 'Open complaints', 'complaints')}${stat(pending, 'Pending leaves', 'leaves')}${stat(state.notices.length, 'Notices', 'notices')}</div>
      <h2>Latest notices</h2>${list(notices, noticeCard, 'No notices yet.')}`;
  }],
  rooms: ['🛏️', 'Rooms', () => {
    if (isAdmin()) return `<div class="toolbar">${btn('+ Add room', 'add-room', '', 'primary')}</div>
      ${list([...state.rooms].sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true })), r => roomCard(r, true), 'No rooms yet. Add your first room.')}`;
    const mine = state.rooms.find(r => r.id === state.user.roomId);
    return `<h2>My room</h2>${mine ? `<div class="grid">${roomCard(mine)}</div>` : empty('No room allotted yet. Please contact the warden.')}
      <h2 style="margin-top:1rem">Available rooms</h2>${list(state.rooms.filter(r => roomStatus(r) === 'Available' && r !== mine), r => roomCard(r), 'No vacant rooms right now.')}`;
  }],
  students: ['🎓', 'Students', () => {
    const students = state.users.filter(u => u.role === 'student');
    return `<div class="toolbar"><input id="search" placeholder="Search name, email, course, room..." value="${esc(search)}"></div>
      <div class="card table-wrap"><table><thead><tr><th>Name</th><th>Contact</th><th>Course</th><th>Room</th><th>Actions</th></tr></thead><tbody>
      ${students.map(s => `<tr data-search="${esc(`${s.name} ${s.email} ${s.course} ${s.roomId}`.toLowerCase())}"><td><b>${esc(s.name)}</b></td>
        <td>${esc(s.email)}<br><span class="muted">${esc(s.phone)}</span></td><td>${esc(s.course)} · Y${esc(s.year)}</td><td>${esc(s.roomId || '—')}</td>
        <td>${btn('View', 'view-student', s.id)} ${btn('Room', 'assign', s.id)} ${btn('Remove', 'remove-student', s.id, 'danger')}</td></tr>`).join('') || '<tr><td colspan="5">No students yet.</td></tr>'}
      </tbody></table></div>`;
  }],
  complaints: ['🛠️', 'Complaints', () => `${isAdmin() ? '' : `<div class="toolbar">${btn('+ New complaint', 'new-complaint', '', 'primary')}</div>`}
    ${list(newest(state.complaints), complaintCard, 'No complaints. All good!')}`],
  leaves: ['🧳', 'Leave Requests', () => `${isAdmin() ? '' : `<div class="toolbar">${btn('+ Apply for leave', 'new-leave', '', 'primary')}</div>`}
    ${list(newest(state.leaves), leaveCard, 'No leave requests yet.')}`],
  notices: ['📢', 'Notice Board', () => `${isAdmin() ? `<div class="toolbar">${btn('+ Post notice', 'new-notice', '', 'primary')}</div>` : ''}
    ${list(newest(state.notices), noticeCard, 'No announcements yet.')}`],
  profile: ['👤', 'Profile', () => {
    const u = state.user;
    const input = (name, label) => `<label>${label}<input name="${name}" value="${esc(u[name])}" maxlength="200"></label>`;
    return `<form id="profileForm" class="card" style="max-width:640px">
      <p class="muted" style="margin-bottom:1rem">${esc(u.email)} · ${esc(u.role)}${u.roomId ? ` · Room ${esc(u.roomId)}` : ''}</p>
      <div class="row">${input('name', 'Full name')}${input('phone', 'Phone')}</div>
      ${isAdmin() ? '' : `<div class="row">${input('course', 'Course')}${input('year', 'Year')}</div>
      <div class="row">${input('guardianName', 'Parent / guardian name')}${input('guardianPhone', 'Guardian phone')}</div>${input('address', 'Home address')}`}
      <button class="btn primary">Save changes</button></form>`;
  }]
};
const menu = () => isAdmin() ? ['dashboard', 'students', 'rooms', 'complaints', 'leaves', 'notices', 'profile'] : ['dashboard', 'rooms', 'complaints', 'leaves', 'notices', 'profile'];

/* ---------- rendering + routing ---------- */
function filterRows() {
  document.querySelectorAll('[data-search]').forEach(tr => tr.hidden = !tr.dataset.search.includes(search.toLowerCase()));
}
function render() {
  if (!state.user) return;
  const hash = location.hash.slice(1);
  const next = menu().includes(hash) ? hash : 'dashboard';
  const changed = next !== route;
  const view = $('#view');
  if (!changed && view.querySelector('[data-dirty]')) return; // don't wipe what the user is typing
  route = next;
  const typing = document.activeElement?.id === 'search';
  view.classList.toggle('enter', changed);
  view.innerHTML = pages[route][2]();
  $('#pageTitle').textContent = pages[route][1];
  $('#nav').innerHTML = menu().map(k => `<a href="#${k}" class="${k === route ? 'active' : ''}">${pages[k][0]} ${pages[k][1]}</a>`).join('');
  $('#avatar').textContent = (state.user.name || '?')[0].toUpperCase();
  filterRows();
  if (typing) $('#search')?.focus();
  if (changed) view.querySelectorAll('[data-count]').forEach(countUp);
}
function countUp(el) {
  const end = Number(el.dataset.count);
  if (!Number.isFinite(end) || el.closest('[href="#rooms"]') && !isAdmin()) return;
  const start = performance.now();
  const step = now => { const p = Math.min(1, Math.max(0, (now - start) / 600)); el.textContent = Math.round(end * p); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

/* ---------- actions ---------- */
const find = (key, id) => state[key].find(x => x.id === id);
const mine = () => ({ uid: state.user.id, name: state.user.name, room: state.user.roomId || '', createdAt: Date.now() });

const actions = {
  'new-complaint': () => openForm('New complaint', [
    ['category', 'Category', 'select', ['Electrical', 'Plumbing', 'Cleaning', 'Food', 'Internet', 'Furniture', 'Other']],
    ['priority', 'Priority', 'select', ['Low', 'Medium', 'High']], ['title', 'Title'], ['description', 'Description', 'textarea']],
    v => store.add('complaints', { ...v, ...mine(), status: 'Open', reply: '' })),
  'edit-complaint': id => {
    const c = find('complaints', id);
    const order = [c.status, ...['Open', 'In Progress', 'Resolved'].filter(s => s !== c.status)];
    openForm('Update complaint', [['status', 'Status', 'select', order], ['reply', 'Reply to student', 'textarea', c.reply || '']],
      v => store.update('complaints', id, v));
  },
  'new-leave': () => openForm('Apply for leave', [['type', 'Type', 'select', ['Home', 'Medical', 'Emergency', 'Other']], ['from', 'From', 'date', today()], ['to', 'To', 'date', today()], ['reason', 'Reason', 'textarea']],
    v => {
      if (v.from < today() || v.to < v.from) throw new Error('Check your dates: no past dates, and "To" cannot be before "From".');
      return store.add('leaves', { ...v, ...mine(), status: 'Pending', remark: '' });
    }),
  'approve-leave': id => run(() => store.update('leaves', id, { status: 'Approved' }), 'Leave approved'),
  'reject-leave': id => openForm('Reject leave', [['remark', 'Reason for rejection', 'textarea']], v => store.update('leaves', id, { ...v, status: 'Rejected' })),
  'new-notice': () => openForm('Post announcement', [['title', 'Title'], ['priority', 'Priority', 'select', ['General', 'Important', 'Urgent']], ['body', 'Message', 'textarea']],
    v => store.add('notices', { ...v, author: state.user.name, createdAt: Date.now() })),
  'delete-notice': id => confirm('Delete this notice?') && run(() => store.remove('notices', id), 'Notice deleted'),
  'add-room': () => openForm('Add room', [['number', 'Room number'], ['floor', 'Floor'], ['type', 'Type', 'select', ['Non-AC', 'AC']], ['capacity', 'Capacity (beds)', 'number', '2']],
    v => {
      if (!/^[A-Za-z0-9-]+$/.test(v.number)) throw new Error('Room number: use letters, digits or - only.');
      return store.createRoom({ ...v, capacity: Number(v.capacity), status: 'active', occupants: [] });
    }),
  'toggle-room': id => run(() => store.update('rooms', id, { status: find('rooms', id).status === 'active' ? 'maintenance' : 'active' }), 'Room updated'),
  'delete-room': id => {
    if (find('rooms', id).occupants.length) return toast('Move the students out before deleting this room.', 'error');
    if (confirm('Delete this room?')) run(() => store.remove('rooms', id), 'Room deleted');
  },
  assign: id => {
    const s = find('users', id);
    const options = [['', 'No room'], ...state.rooms.filter(r => roomStatus(r) === 'Available' && r.id !== s.roomId).map(r => [r.id, `Room ${r.number} (${r.capacity - r.occupants.length} free)`])];
    openForm(`Allot room to ${esc(s.name)}`, [['room', 'Room', 'select', options]], v => store.allocate(id, v.room || null));
  },
  'view-student': id => {
    const s = find('users', id), m = $('#modal');
    const rows = [['Email', s.email], ['Phone', s.phone], ['Course', s.course], ['Year', s.year], ['Room', s.roomId], ['Guardian', s.guardianName], ['Guardian phone', s.guardianPhone], ['Address', s.address]];
    m.innerHTML = `<h2>${esc(s.name)}</h2>${rows.map(([k, v]) => `<p><b>${k}:</b> ${esc(v || '—')}</p>`).join('')}<div class="actions"><button class="btn" data-close>Close</button></div>`;
    m.querySelector('[data-close]').onclick = () => m.close();
    m.showModal();
  },
  'remove-student': id => confirm('Remove this student and free their bed?') &&
    run(async () => { await store.allocate(id, null); await store.remove('users', id); }, 'Student removed')
};

$('#view').addEventListener('click', e => {
  const b = e.target.closest('[data-action]');
  if (b) actions[b.dataset.action](b.dataset.id);
});
$('#view').addEventListener('input', e => {
  if (e.target.id === 'search') { search = e.target.value; filterRows(); }
  e.target.closest('#profileForm')?.setAttribute('data-dirty', '');
});
$('#view').addEventListener('submit', async e => {
  if (e.target.id !== 'profileForm') return;
  e.preventDefault();
  const values = Object.fromEntries(new FormData(e.target));
  if (!values.name.trim()) return toast('Name cannot be empty.', 'error');
  const form = e.target;
  form.removeAttribute('data-dirty');
  if (!await run(() => store.update('users', state.user.id, values), 'Profile updated')) form.setAttribute('data-dirty', '');
});

/* ---------- authentication UI ---------- */
let signup = false, role = 'student';
const card = $('.auth-card');
function syncAuth() {
  card.classList.toggle('signup', signup);
  card.dataset.role = role;
  $('#authSubmit').textContent = signup ? `Create ${role} account` : `Log in as ${role}`;
  $('#toggleMode').textContent = signup ? 'Already have an account? Log in' : 'New here? Create an account';
}
$('#roleTabs').onclick = e => {
  if (!e.target.dataset.role) return;
  role = e.target.dataset.role;
  [...$('#roleTabs').children].forEach(b => b.classList.toggle('active', b === e.target));
  syncAuth();
};
$('#toggleMode').onclick = e => { e.preventDefault(); signup = !signup; syncAuth(); };
$('#forgot').onclick = e => {
  e.preventDefault();
  const email = $('#authForm').email.value.trim();
  if (!email) return toast('Type your email first.', 'error');
  run(() => store.resetPassword(email), 'Password reset email sent');
};
let wantedRole = null; // the tab chosen at login
$('#authForm').onsubmit = async e => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(e.target));
  v.email = v.email.trim().toLowerCase();
  if (!v.email || v.password.length < 6 || (signup && !v.name.trim())) return toast('Fill in all fields (password: 6+ characters).', 'error');
  if (role === 'admin') { delete v.course; delete v.year; } else delete v.adminCode;
  $('#authSubmit').disabled = true;
  wantedRole = role;
  await run(() => signup ? store.signUp({ ...v, role }) : store.signIn(v.email, v.password));
  $('#authSubmit').disabled = false;
};
$('#demoHint').hidden = !isDemo;
$('#demoHint').onclick = e => {
  const r = e.target.dataset.demo;
  if (r) { wantedRole = r; run(() => store.signIn(`${r}@demo.com`, `${r}123`)); }
};

/* ---------- shell ---------- */
$('#logout').onclick = () => store.signOut();
$('#menuBtn').onclick = () => $('#sidebar').classList.add('open');
$('#scrim').onclick = $('#nav').onclick = () => $('#sidebar').classList.remove('open');
window.addEventListener('hashchange', render);

function setTheme(t) { document.documentElement.dataset.theme = t; try { localStorage.setItem('theme', t); } catch {} }
let saved; try { saved = localStorage.getItem('theme'); } catch {}
setTheme(saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

initAssistant({ state, store, isDemo, open: (page, action) => { location.hash = page; if (action) actions[action](); } });

/* ---------- session ---------- */
function start(user) {
  stops.forEach(stop => stop()); stops = [];
  Object.assign(state, { users: [], rooms: [], complaints: [], leaves: [], notices: [] });
  route = ''; search = '';
  $('#modal').close();
  $('#aiPanel').classList.remove('open');
  if (!user) return;
  const own = user.role === 'admin' ? null : user.id;
  const sources = [['rooms'], ['notices'], ['complaints', own], ['leaves', own]];
  if (user.role === 'admin') sources.push(['users']);
  stops = sources.map(([name, uid]) => store.watch(name, uid,
    rows => { state[name] = rows; render(); },
    err => toast(`Could not load ${name}: ${err.message}`, 'error')));
  greet();
}
store.onUser(user => {
  const sessionChanged = user?.id !== state.user?.id;
  state.user = user;
  $('#auth').hidden = !!user;
  $('#app').hidden = !user;
  if (!user) { if (sessionChanged) { start(null); location.hash = ''; $('#authForm').reset(); } return; }
  if (sessionChanged) {
    if (wantedRole && wantedRole !== user.role) toast(`This is a ${user.role} account, so the ${user.role} dashboard is open.`);
    start(user);
  }
  render();
});
syncAuth();
