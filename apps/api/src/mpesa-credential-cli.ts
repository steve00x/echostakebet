// Makes the M-Pesa B2C security credential from your initiator password and
// Safaricom's public certificate, and saves it to .env as MPESA_SECURITY_CREDENTIAL.
// Usage: npm run mpesa-credential -- path\to\SandboxCertificate.cer
// The password is typed here (hidden) and never printed or stored.
import { constants, publicEncrypt, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emitKeypressEvents } from 'node:readline';

const certPath = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!certPath || !existsSync(certPath)) {
  console.error('Usage: npm run mpesa-credential -- path\\to\\SandboxCertificate.cer');
  console.error('Download the certificate from the Daraja portal (Docs -> Security credentials): the Sandbox one for MPESA_ENV=sandbox, the Production one when live.');
  process.exit(1);
}

let publicKey;
try {
  const raw = readFileSync(certPath);
  // .cer files come as PEM text or binary DER; X509Certificate accepts both.
  publicKey = new X509Certificate(raw).publicKey;
} catch (e) {
  console.error(`That file isn't a certificate Node can read: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}

function askHidden(question: string): Promise<string> {
  return new Promise((done) => {
    const input = process.stdin;
    process.stdout.write(question);
    let value = '';
    emitKeypressEvents(input);
    if (input.isTTY) input.setRawMode(true);
    const onKey = (ch: string, key: { name?: string; ctrl?: boolean } | undefined) => {
      if (key?.ctrl && key.name === 'c') process.exit(130);
      if (key?.name === 'return' || key?.name === 'enter') {
        input.off('keypress', onKey);
        if (input.isTTY) input.setRawMode(false);
        input.pause();
        process.stdout.write('\n');
        done(value);
      } else if (key?.name === 'backspace') {
        value = value.slice(0, -1);
      } else if (ch && !key?.ctrl) {
        value += ch;
      }
    };
    input.on('keypress', onKey);
    input.resume();
  });
}

const password = await askHidden('Initiator password (from the Daraja Test Credentials page; hidden as you type): ');
if (!password) {
  console.error('No password entered.');
  process.exit(1);
}
// Safaricom's documented method: RSA encryption with PKCS #1 v1.5 padding, then base64.
const credential = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(password, 'utf8')).toString('base64');

const envPath = resolve('.env');
let env = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
const line = `MPESA_SECURITY_CREDENTIAL=${credential}`;
env = /^MPESA_SECURITY_CREDENTIAL=.*$/m.test(env) ? env.replace(/^MPESA_SECURITY_CREDENTIAL=.*$/gm, line) : `${env.replace(/\n*$/, '\n')}${line}\n`;
writeFileSync(envPath, env);
console.log(`Saved a new MPESA_SECURITY_CREDENTIAL (${credential.length} characters) to ${envPath}.`);
console.log('Restart EchoStake (Ctrl+C, then npm start) for it to take effect.');
