import {useEffect, useState} from 'react';
import {api} from '../api.ts';
import {ExternalMcpSettings} from '../assistant/Mcp.tsx';

type Status = {state:string; port:number; endpoint:string; error:string; tablebasePath?:string};
export function McpSettings({language}:{language:string}) {
  const de = language === 'de', el = language === 'el';
  const t = (en:string, german:string, greek:string) => de ? german : el ? greek : en;
  const [status,setStatus] = useState<Status>();
  const [port,setPort] = useState('29176');
  const [notice,setNotice] = useState('');
  const [tablebasePath,setTablebasePath] = useState('');
  useEffect(() => {
    let alive = true;
    let initial = true;
    const refresh = async () => {
      try { const s = await api.get<Status>('/api/mcp/control'); if (alive) { setStatus(s); if (initial) { setPort(String(s.port)); setTablebasePath(s.tablebasePath??''); initial = false; } } }
      catch (e) { if (alive) setNotice(String(e)); }
    };
    void refresh(); const timer = setInterval(refresh,1000);
    return () => { alive=false; clearInterval(timer); };
  },[]);
  const off = status?.state === 'stopped';
  async function toggle() {
    try {
      setNotice('');
      setStatus(await api.post<Status>('/api/mcp/control/'+(off?'start':'stop'), off?{port:Number(port)}:{}));
    } catch (e) { setNotice(String(e)); }
  }
  async function saveTablebasePath() {
    try {
      await api.put('/api/settings/ui',{mcpTablebasePath:tablebasePath.trim()});
      setNotice(t('Tablebase directory saved','Tablebase-Verzeichnis gespeichert','Ο φάκελος tablebase αποθηκεύτηκε'));
    } catch (e) { setNotice(String(e)); }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value === 'token' ? (await api.post<{token:string}>('/api/mcp/control/token',{})).token : value);
      setNotice(t('Copied','Kopiert','Αντιγράφηκε'));
    } catch (e) { setNotice(String(e)); }
  }
  const running = status?.state === 'running';
  const stateLabel = running ? t('Running', 'Läuft', 'Ενεργός')
    : off ? t('Stopped', 'Gestoppt', 'Ανενεργός')
    : status?.state === 'starting' ? t('Starting…', 'Startet…', 'Εκκίνηση…')
    : status?.state === 'stopping' ? t('Stopping…', 'Stoppt…', 'Διακοπή…') : '…';

  return <div id="set-mcp" className="ras-whisper-card">
    <div className="ras-whisper-head">
      <strong>{t('Ruru Assistant · MCP connection', 'Ruru Assistant · MCP-Verbindung', 'Ruru Assistant · Σύνδεση MCP')}</strong>
      <div className="ras-row">
        <span role="status" aria-live="polite">{stateLabel}</span>
        <button type="button" disabled={!off && !running} onClick={toggle}>
          {off ? t('Start', 'Starten', 'Έναρξη') : t('Stop', 'Stoppen', 'Διακοπή')}
        </button>
      </div>
    </div>
    <details className="ras-mcp-details">
      <summary>{t('Connection details and Syzygy', 'Verbindungsdetails und Syzygy', 'Στοιχεία σύνδεσης και Syzygy')}</summary>
      <div className="ras-mcp-body">
        <label>Port <input type="number" min={1024} max={65535} value={off?port:status?.port??port} disabled={!off} onChange={e=>setPort(e.target.value)}/></label>
        {status?.endpoint && <p><code>{status.endpoint}</code>{' '}<button onClick={()=>copy(status.endpoint)}>{t('Copy URL','URL kopieren','Αντιγραφή URL')}</button>{' '}<button onClick={()=>copy('token')}>{t('Copy bearer token','Bearer-Token kopieren','Αντιγραφή διακριτικού')}</button></p>}
        <p><label>{t('Local Syzygy directory','Lokales Syzygy-Verzeichnis','Τοπικός φάκελος Syzygy')} <input type="text" value={tablebasePath} disabled={!off} onChange={e=>setTablebasePath(e.target.value)} style={{width:'min(100%, 30rem)'}}/></label>{' '}<button type="button" disabled={!off||tablebasePath.trim()===(status?.tablebasePath??'')} onClick={saveTablebasePath}>{t('Save Syzygy path','Syzygy-Pfad speichern','Αποθήκευση διαδρομής Syzygy')}</button></p>
      </div>
    </details>
    {(status?.error || notice) && <p role="status">{status?.error || notice}</p>}
    <ExternalMcpSettings />
  </div>;
}
