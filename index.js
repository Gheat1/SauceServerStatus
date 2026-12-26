// Sauce Server Status: watches shredsauce.com and tells Discord when it goes
// down or comes back. See README.md for how the outage handling works.
const fs = require('node:fs');
const path = require('node:path');
const { probeUrl, weAreOnline } = require('./src/probe');
const { Monitor } = require('./src/monitor');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env: use the environment */ }

const TOKEN = (process.env.TOKEN || '').trim();
// What to watch: "name=url" pairs, comma separated.
const TARGETS = (process.env.CHECK_URLS ||
  'Shredsauce=https://shredsauce.com/,Shredsauce beta=https://shredsauce.com/beta/')
  .split(',').map((pair) => {
    const i = pair.indexOf('=');
    return { name: pair.slice(0, i).trim(), url: pair.slice(i + 1).trim() };
  });
const CHANNEL_IDS = (process.env.CHANNEL_IDS ||
  '1362505260945379398,1360242307185774802,1367713718267285515')
  .split(',').map((s) => s.trim()).filter(Boolean);
const INTERVAL_MS = Number(process.env.CHECK_INTERVAL_SEC || 60) * 1000;
const RECHECK_MS = 15_000; // while confirming a change
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, 'state.json');

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---- one-off check, no Discord: `node index.js --check` -------------------
if (process.argv.includes('--check')) {
  (async () => {
    let allOk = true;
    for (const t of TARGETS) {
      const r = await probeUrl(t.url);
      allOk &&= r.ok;
      console.log(`${t.name} (${t.url}): ${r.ok ? 'UP' : 'NOT RESPONDING'} (${r.status ?? r.error}, ${r.ms} ms)`);
    }
    console.log(`our own connection: ${(await weAreOnline()) ? 'online' : 'OFFLINE'}`);
    process.exit(allOk ? 0 : 1);
  })();
  return;
}

// ---- state on disk, so a restart remembers what it last told people -------
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return null; }
}
function saveState() {
  const all = { targets: {} };
  for (const t of TARGETS) all.targets[t.name] = t.monitor.state;
  try {
    fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(all));
    fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
  } catch (e) { log('could not save state:', e.message); }
}

let saved = loadState();
// v2.0 kept a single state for the main site at the top level.
if (saved && !saved.targets) saved = { targets: { [TARGETS[0].name]: saved } };
for (const t of TARGETS) {
  t.monitor = new Monitor({
    probeTarget: () => probeUrl(t.url),
    probeControl: () => weAreOnline(),
    state: saved?.targets?.[t.name],
  });
}
const lastSeen = Math.max(0, ...TARGETS.map((t) => t.monitor.state.lastCheck || 0));
if (lastSeen && Date.now() - lastSeen > 3 * INTERVAL_MS) {
  log(`was offline for ${fmtDuration(Date.now() - lastSeen)}; resuming quietly`);
}

// ---- Discord --------------------------------------------------------------
const { Client, GatewayIntentBits, ActivityType, Events, MessageFlags } = require('discord.js');
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

function fmtDuration(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
const ts = (ms, style = 'R') => `<t:${Math.floor(ms / 1000)}:${style}>`;

function setPresence() {
  if (!client.isReady()) return;
  const down = TARGETS.filter((t) => t.monitor.state.status === 'down');
  client.user.setPresence({
    status: down.length ? 'dnd' : 'online',
    activities: [{
      name: down.length ? `${down.map((t) => t.name).join(' + ')} DOWN` : 'Shredsauce: all up',
      type: ActivityType.Watching,
    }],
  });
}

let announcing = false;
async function announce() {
  if (announcing || !client.isReady()) return;
  // Everything owed goes out as one message, so the whole site dropping at
  // once is one post per channel, not one per page.
  const owed = TARGETS.map((t) => ({ t, p: t.monitor.pending() })).filter((o) => o.p);
  if (!owed.length) return;
  announcing = true;
  try {
    const text = owed.map(({ t, p }) => (p.status === 'down'
      ? `❌ **${t.name} is down.** Not responding since ${ts(p.since, 't')}.`
      : `✅ **${t.name} is back up.**${p.outageMs ? ` It was down for ${fmtDuration(p.outageMs)}.` : ''}`)).join('\n');
    let delivered = 0;
    for (const id of CHANNEL_IDS) {
      try {
        const ch = await client.channels.fetch(id);
        if (ch?.isTextBased()) { await ch.send(text); delivered += 1; }
      } catch (e) { log(`could not post to ${id}: ${e.message}`); }
    }
    // Nothing got through (Discord unreachable): leave it owed, retry next check.
    if (delivered > 0) {
      for (const { t, p } of owed) {
        if (t.monitor.pending()?.status === p.status) t.monitor.markAnnounced();
        log(`announced "${t.name} ${p.status}" to ${delivered}/${CHANNEL_IDS.length} channels`);
      }
      saveState();
    }
  } finally { announcing = false; }
}

client.once(Events.ClientReady, async () => {
  log(`logged in as ${client.user.tag}`);
  try {
    await client.application.commands.set([
      { name: 'status', description: 'Check if Shredsauce is up' },
    ]);
  } catch (e) { log('could not register /status:', e.message); }
  setPresence();
  announce();
});
client.on(Events.ShardResume, () => { setPresence(); announce(); });
client.on(Events.Error, (e) => log('discord error:', e.message));

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'status') return;
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const lines = await Promise.all(TARGETS.map(async (t) => {
      const r = await probeUrl(t.url);
      const s = t.monitor.state;
      if (r.ok && s.status === 'up') return `✅ ${t.name} is **up** (answered in ${r.ms} ms). Up since ${ts(s.since)}.`;
      if (r.ok) return `✅ ${t.name} is answering again (${r.ms} ms). It went down ${ts(s.since)}; confirming it is stable.`;
      if (s.status === 'down') return `❌ ${t.name} is **down**. Not responding since ${ts(s.since)}.`;
      return `⚠️ ${t.name} did not answer just now. Checking again before calling it down.`;
    }));
    await interaction.editReply(lines.join('\n'));
  } catch (e) { log('/status failed:', e.message); }
});

async function login() {
  if (!TOKEN) { log('no TOKEN set: monitoring only, nothing will be posted to Discord'); return; }
  try {
    await client.login(TOKEN);
  } catch (e) {
    if (e.code === 'TokenInvalid') { log('Discord rejected the TOKEN: fix .env and restart'); return; }
    log(`Discord login failed (${e.message}); retrying in 30s`);
    setTimeout(login, 30_000);
  }
}

// ---- the loop -------------------------------------------------------------
async function loop() {
  await Promise.all(TARGETS.map(async (t) => {
    const before = t.monitor.state.status;
    let result = 'error';
    try {
      result = await t.monitor.tick();
    } catch (e) { log(`${t.name}: check crashed:`, e.message); }
    if (result === 'blind') log(`${t.name}: our own connection is down; not judging it`);
    if (result === 'fail') log(`${t.name}: no answer from ${t.url} (${t.monitor.fails}/${t.monitor.failThreshold})`);
    if (t.monitor.state.status !== before) log(`${t.name}: ${before} -> ${t.monitor.state.status}`);
  }));
  setPresence();
  saveState();
  await announce();
  setTimeout(loop, TARGETS.some((t) => t.monitor.unsettled) ? RECHECK_MS : INTERVAL_MS);
}

log(`watching ${TARGETS.map((t) => t.url).join(' and ')} every ${INTERVAL_MS / 1000}s`);
login();
loop();
