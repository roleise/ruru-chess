import {useEffect, useState} from 'react';
import {api} from '../api.ts';

type Status = {state:string; port:number; endpoint:string; error:string; tablebasePath?:string};
export function McpSettings({language}:{language:string}) {
  const de = language === 'de', el = language === 'el';
  const t = (en:string, german:string, greek:string) => de ? german : el ? greek : en;
  const [status,setStatus] = useState<Status>();
  const [port,setPort] = useState('29173');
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
  return <section id="set-mcp"><h2>MCP-Server</h2>
    <p>{t('Opens a working board. Ruru databases are available for reading and searching; selected games are processed as working copies.','Öffnet ein Arbeitsbrett. Ruru-Datenbanken sind lesend durchsuchbar; ausgewählte Partien werden als Arbeitskopien verarbeitet.','Ανοίγει σκακιέρα εργασίας. Οι βάσεις Ruru είναι διαθέσιμες για ανάγνωση και αναζήτηση· οι επιλεγμένες παρτίδες ανοίγουν ως αντίγραφα εργασίας.')}</p>
    <p>{t('Working copies are temporary. To keep an edited game, save it explicitly as a new copy in My Games or export the PGN.','Arbeitskopien sind temporär. Zum dauerhaften Speichern die bearbeitete Partie ausdrücklich als neue Kopie in My Games speichern oder die PGN exportieren.','Τα αντίγραφα εργασίας είναι προσωρινά. Αποθηκεύστε ρητά την επεξεργασμένη παρτίδα ως νέο αντίγραφο στις Παρτίδες μου ή εξαγάγετε το PGN.')}</p>
    <label>Port <input type="number" min={1024} max={65535} value={off?port:status?.port??port} disabled={!off} onChange={e=>setPort(e.target.value)}/></label>
    {' '}<button type="button" disabled={!status || status.state==='stopping'} onClick={toggle}>{off?t('Start','Starten','Έναρξη'):t('Stop','Stoppen','Διακοπή')}</button>
    {' '}<strong role="status" aria-live="polite">{status?.state==='running'?t('Running','Läuft','Ενεργός'):off?t('Stopped','Gestoppt','Ανενεργός'):status?.state==='starting'?t('Starting…','Startet…','Εκκίνηση…'):status?.state==='stopping'?t('Stopping…','Stoppt…','Διακοπή…'):'…'}</strong>
    {status?.endpoint && <p><code>{status.endpoint}</code>{' '}<button onClick={()=>copy(status.endpoint)}>{t('Copy URL','URL kopieren','Αντιγραφή URL')}</button>{' '}<button onClick={()=>copy('token')}>{t('Copy bearer token','Bearer-Token kopieren','Αντιγραφή διακριτικού')}</button></p>}
    <p><label>{t('Local Syzygy directory','Lokales Syzygy-Verzeichnis','Τοπικός φάκελος Syzygy')} <input type="text" value={tablebasePath} disabled={!off} onChange={e=>setTablebasePath(e.target.value)} style={{width:'min(100%, 30rem)'}}/></label>{' '}<button type="button" disabled={!off||tablebasePath.trim()===(status?.tablebasePath??'')} onClick={saveTablebasePath}>{t('Save','Speichern','Αποθήκευση')}</button></p>
    <p role="status">{status?.error || notice}</p>
  </section>;
}
