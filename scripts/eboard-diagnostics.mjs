// Read-only status report from a running Ruru server. Scanning is explicit and never connects.
const port = Number(process.argv.find((arg) => arg.startsWith('--port='))?.slice(7) ?? 4747);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
const scan = process.argv.includes('--scan-bluetooth');
const base = `http://127.0.0.1:${port}/api/board`;
const readiness = await fetch(`${base}/diagnostics`).then((r) => r.json());
if (readiness.nativeHelper) await fetch(`${base}/ports`, { method: 'POST', signal: AbortSignal.timeout(5000) });
const response = await fetch(`${base}/diagnostics${scan ? '/scan' : ''}`, { method: scan ? 'POST' : 'GET', signal: AbortSignal.timeout(20000) });
const result = await response.json();
console.log(JSON.stringify(result, null, 2));
if (!response.ok) process.exitCode = 1;
if (process.argv.includes('--require-usb-device') && !result.usbPorts) process.exitCode = 1;
if (process.argv.includes('--require-bluetooth-device') && (!scan || !result.bluetoothScan?.matchingDevices)) process.exitCode = 1;
