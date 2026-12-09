// Message content for #faq, #regeln and #fehlercodes, built from loader/api/contract.json
// so error messages and recommendations stay in sync with the launcher.
import { chunkBlocks, DISCORD_INVITE } from './lib.mjs';

export const POSTS = {
  faq:         { title: 'Häufige Fragen', head: 'nx_faq',   needs: ['nx_faq', 'nx_arrow'] },
  regeln:      { title: 'Regeln',         head: 'nx_rules', needs: ['nx_rules', 'nx_arrow'] },
  fehlercodes: { title: 'Fehlercodes',    head: 'nx_fail',  needs: ['nx_fail', 'nx_arrow'] },
};

// ctx: { tag(name) -> '<:name:id>', channel(key) -> '<#id>' or '#name' }
const rec = (contract, code) => contract.error_codes[code].recommendation;

function faqEntries(c, ch) {
  return [
    {
      q: 'Der Launcher meldet „Kein Mitglied des Discord-Servers".',
      cause: 'Der Launcher prüft beim Start, ob dein Discord-Konto auf diesem Server ist, danach alle 5 s für höchstens 5 Minuten (`E_GUILD_MISSING`, `E_GUILD_TIMEOUT`).',
      todo: `Über <https://discord.gg/${DISCORD_INVITE}> beitreten und den Launcher offen lassen. Nach 5 Minuten den Launcher neu starten.`,
    },
    {
      q: 'Die Anmeldung bricht ab.',
      cause: 'Die Discord-Anmeldung im Browser muss in 120 s abgeschlossen sein (`E_AUTH_TIMEOUT`). `E_AUTH_STATE` heißt, die Antwort gehörte nicht zu deinem Anmeldeversuch.',
      todo: `${rec(c, 'E_AUTH_STATE')} Im Browser direkt bestätigen.`,
    },
    {
      q: 'Ich werde abgemeldet.',
      cause: 'Eine Sitzung gilt 15 Minuten ab der letzten Verlängerung (`E_TOKEN_EXPIRED`).',
      todo: rec(c, 'E_TOKEN_EXPIRED'),
    },
    {
      q: 'Mein Schlüssel wird abgelehnt.',
      cause: 'Schlüssel haben das Format `XXXX-XXXX-XXXX` (A–Z, 0–9) und gelten einmal. `E_LICENCE_INVALID`: ungültig oder schon eingelöst. `E_LICENCE_EXPIRED`: Laufzeit vorbei.',
      todo: `${rec(c, 'E_LICENCE_INVALID')} Bei \`E_LICENCE_EXPIRED\`: ${rec(c, 'E_LICENCE_EXPIRED')}`,
    },
    {
      q: 'Lizenz an anderes Gerät gebunden.',
      cause: 'Die Lizenz ist an die Hardware-ID des Geräts gebunden, auf dem sie eingelöst wurde. Nur ein SHA-256-Hash davon verlässt dein Gerät (`E_HWID_MISMATCH`).',
      todo: `${rec(c, 'E_HWID_MISMATCH')} Bei \`E_HWID_QUOTA\`: ${rec(c, 'E_HWID_QUOTA')}`,
    },
    {
      q: 'Die Vorprüfung schlägt fehl.',
      cause: 'Vor dem Start prüft der Launcher der Reihe nach Plattform, DLL, FTDI-Treiber, LeechCore, FPGA und Firmware. `E_DMA_NOT_FOUND`: Karte nicht gefunden. `E_FPGA_INIT`: FPGA startet nicht.',
      todo: `${rec(c, 'E_DMA_NOT_FOUND')} Bei \`E_FPGA_INIT\`: ${rec(c, 'E_FPGA_INIT')}`,
    },
    {
      q: 'Firmware-Version stimmt nicht überein.',
      cause: '`E_FW_MISMATCH`: Die Firmware der Karte passt nicht zur erwarteten Version. `E_FW_FLASH`: Das Aktualisieren ist fehlgeschlagen.',
      todo: rec(c, 'E_FW_MISMATCH'),
    },
    {
      q: 'Download oder Start bricht mit Prüffehler ab.',
      cause: '`E_CHECKSUM`: Der Download ist beschädigt. `E_INTEGRITY`: Dateien des Launchers wurden verändert.',
      todo: `${rec(c, 'E_CHECKSUM')} Bei \`E_INTEGRITY\`: ${rec(c, 'E_INTEGRITY')}`,
    },
    {
      q: 'Wie erreiche ich den Support?',
      cause: `Ein Fehler lässt sich nur mit Code und Log nachvollziehen. Alle Codes stehen in ${ch('fehlercodes')}.`,
      todo: `Ticket in ${ch('tickets')} öffnen, Fehlercode und Log anhängen. Tokens und Hardware-ID sind im Log geschwärzt.`,
    },
  ];
}

function ruleEntries(c, ch) {
  return [
    { rule: 'Mitgliedschaft ist Voraussetzung.', why: 'Der Launcher prüft bei jedem Start, ob du auf diesem Server bist. Ohne Mitgliedschaft startet er nicht (`E_GUILD_MISSING`).' },
    { rule: 'Eine Lizenz, ein Gerät.', why: 'Die Lizenz ist an die Hardware-ID gebunden (`E_HWID_MISMATCH`). Gerätewechsel nur über den Support, das Kontingent ist begrenzt (`E_HWID_QUOTA`).' },
    { rule: 'Schlüssel nie teilen oder öffentlich posten.', why: 'Ein Schlüssel gilt einmal. Wer ihn zuerst einlöst, bindet ihn an sein Gerät; danach ist er für dich ungültig (`E_LICENCE_INVALID`).' },
    { rule: `Nur den Launcher aus ${ch('download')} verwenden.`, why: 'Veränderte Dateien erkennt der Launcher beim Start (`E_INTEGRITY`), beschädigte Downloads an der Prüfsumme (`E_CHECKSUM`).' },
    { rule: `Support läuft über ${ch('tickets')}.`, why: 'Nur im Ticket sieht das Team Fehlercode und Log zusammen. Tokens und Hardware-ID sind im Log geschwärzt.' },
    { rule: 'Gesperrte Konten klären das im Ticket.', why: `\`E_BANNED\`: ${c.error_codes.E_BANNED.message} ${rec(c, 'E_BANNED')}` },
  ];
}

const ERROR_GROUPS = [
  ['Anmeldung', /^E_(AUTH_|TOKEN_|GUILD_)/],
  ['Lizenz und Gerät', /^E_(LICENCE_|HWID_|BANNED)/],
  ['Hardware', /^E_(DMA_|FPGA_|FW_)/],
  ['Download und Dateien', /^E_(CHECKSUM|INTEGRITY)/],
  ['Allgemein', /./],
];
const HIDDEN_CODES = new Set(['E_NOT_IMPLEMENTED']);

export function buildPost(key, contract, ctx) {
  const arrow = ctx.tag('nx_arrow');
  const header = `${ctx.tag(POSTS[key].head)} **${POSTS[key].title}**`;
  if (key === 'faq') {
    const blocks = faqEntries(contract, ctx.channel)
      .map((e) => `${arrow} **${e.q}**\nUrsache: ${e.cause}\nTun: ${e.todo}`);
    return chunkBlocks(header, blocks, { sep: '\n\n' });
  }
  if (key === 'regeln') {
    const blocks = ruleEntries(contract, ctx.channel).map((r) => `${arrow} **${r.rule}**\nGrund: ${r.why}`);
    return chunkBlocks(header, blocks, { sep: '\n\n' });
  }
  if (key === 'fehlercodes') {
    const codes = Object.entries(contract.error_codes).filter(([code]) => !HIDDEN_CODES.has(code));
    const taken = new Set();
    const blocks = [];
    for (const [title, re] of ERROR_GROUPS) {
      const lines = codes.filter(([code]) => re.test(code) && !taken.has(code)).map(([code, e]) => {
        taken.add(code);
        return `${arrow} \`${code}\` ${e.message} Tun: ${e.recommendation}`;
      });
      if (lines.length) blocks.push(`**${title}**\n${lines.join('\n')}`);
    }
    return chunkBlocks(header, blocks, { sep: '\n\n' });
  }
  throw new Error(`Unbekannter Beitrag: ${key}`);
}
