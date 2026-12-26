// Staff: Telegram users you let help with the bot. They can forward cars, tap Approve and answer the
// condition / fuel / body steps. The price question then comes to you; listing, prices, money, agents
// and business questions stay yours. Kept in the private Staff tab of the Sheet.
const { sheet, say, tg, esc, env } = require('./_lib');
const { objects } = require('./_agents');

const all = async () => objects((await sheet('rows', { tab: 'Staff' })).rows);
const find = async (id) => (await all()).find((s) => String(s.ID) === String(id));
const STAFF_COMMANDS = [['help', 'What you can do'], ['approve', 'Start a car\'s steps: /approve 14']];
const STAFF_HELP = `You can help with the Cars by Youni bot:
• Forward car posts (photos + details). I reply with the car's number and an ✅ Approve button.
• Tap Approve (or send /approve 14) and answer condition, fuel and body type.
The price goes to Zee, who sets it and lists the car.`;
const setStaffMenu = (id) => tg('setMyCommands', { commands: STAFF_COMMANDS.map(([command, description]) => ({ command, description })), scope: { type: 'chat', chat_id: Number(id) } }).catch(() => {});

// Someone new messaged the bot in private: ask you once whether they're staff.
async function request(from) {
  const s = await find(from.id);
  if (s?.STATUS === 'pending') return tg('sendMessage', { chat_id: from.id, text: 'Your request is with the owner. You will be told when you are let in.' });
  if (s) return; // removed or rejected: stay quiet
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 60) || 'Unknown';
  await sheet('append', { tab: 'Staff', row: { ID: from.id, NAME: name, USERNAME: from.username || '', STATUS: 'pending', ADDED: new Date().toISOString() } });
  await tg('sendMessage', { chat_id: from.id, text: 'This bot is private. I have asked the owner to let you in.' });
  return tg('sendMessage', { chat_id: env('OWNER_CHAT_ID'), parse_mode: 'HTML',
    text: `👤 <b>${esc(name)}</b>${from.username ? ' @' + esc(from.username) : ''} wants to use the bot as staff (forward cars, approve, answer the steps; you still set every price).`,
    reply_markup: { inline_keyboard: [[{ text: '✅ Make staff', callback_data: 'st:ok:' + from.id }, { text: '✖ Ignore', callback_data: 'st:no:' + from.id }]] } });
}

async function decide(id, ok) {
  const s = await find(id);
  if (!s) return say('No such request.');
  await sheet('update', { tab: 'Staff', key: 'ID', id, set: { STATUS: ok ? 'active' : 'rejected' } });
  if (!ok) return say(`Ignored ${esc(s.NAME)}.`);
  await setStaffMenu(id);
  await tg('sendMessage', { chat_id: Number(id), text: "You're in. " + STAFF_HELP });
  return say(`✅ ${esc(s.NAME)} is staff. /staff lists everyone, /removestaff ${s.ID} takes access away.`);
}

async function list() {
  const s = (await all()).filter((x) => x.STATUS === 'active');
  return say(s.length ? s.map((x) => `<b>${esc(x.NAME)}</b>${x.USERNAME ? ' @' + esc(x.USERNAME) : ''} · ID ${x.ID}`).join('\n') + '\nRemove one with /removestaff and their ID.' : 'No staff yet. Ask them to message the bot; you will get a "Make staff" button.');
}

async function remove(id) {
  const s = await find(id);
  if (!s || s.STATUS !== 'active') return say('Send /removestaff and the staff ID from /staff.');
  await sheet('update', { tab: 'Staff', key: 'ID', id: s.ID, set: { STATUS: 'removed' } });
  await tg('deleteMyCommands', { scope: { type: 'chat', chat_id: Number(s.ID) } }).catch(() => {});
  return say(`${esc(s.NAME)} can no longer use the bot.`);
}

module.exports = { all, find, request, decide, list, remove, STAFF_HELP };
