const API = process.env.API || 'http://localhost:5001';
let n=1;
export async function signIn(no, company='kiboga-fuels') {
  const xff = `10.99.${Math.floor(Math.random()*250)}.${n++%250}`;
  const r = await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: JSON.stringify({ employeeNo: no, password: 'Demo-2026!', company }) });
  const j = await r.json(); if (!r.ok) throw new Error(no+' '+JSON.stringify(j));
  const call = async (method, url, body) => { const res = await fetch(`${API}${url}`, { method, headers: { Authorization: 'Bearer ' + j.token, 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await res.text(); return `${res.status} ${t.slice(0, 220)}`; };
  return { ...j, call, get: (u) => call('GET', u), post: (u, b) => call('POST', u, b ?? {}), put: (u, b) => call('PUT', u, b ?? {}) };
}
