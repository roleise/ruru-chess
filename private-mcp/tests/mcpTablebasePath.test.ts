import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {expect, it, vi} from 'vitest';
import {isolatedTablebaseDir} from '../mcp/tablebase.ts';
import type {Library} from '../src/server/library.ts';

it('permits a host-configured local Syzygy directory only in a managed isolated session',()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-tablebase-path-'));
 const home=path.join(temp,'isolated'),external=path.join(temp,'Syzygy files');
 fs.mkdirSync(home);fs.mkdirSync(external);fs.writeFileSync(path.join(home,'.ruru-mcp-isolated-test'),'fixture');
 fs.writeFileSync(path.join(external,'KQvK.rtbw'),'fixture');
 const stub=vi.spyOn(os,'homedir').mockReturnValue(home);
 const managedSave=process.env.RURU_MCP_MANAGED_SAVE,tablebaseDir=process.env.RURU_MCP_TABLEBASE_DIR;
 const lib={settings:{ui:{mcpTablebasePath:external}}} as unknown as Library;
 try {
  process.env.RURU_MCP_MANAGED_SAVE='0';process.env.RURU_MCP_TABLEBASE_DIR=external;
  expect(()=>isolatedTablebaseDir(lib)).toThrow('Invalid Syzygy directory');
  process.env.RURU_MCP_MANAGED_SAVE='1';
  expect(isolatedTablebaseDir(lib)).toBe(fs.realpathSync(external));
  const dtz=path.join(external,'Syzygy6DTZ');fs.mkdirSync(dtz);fs.writeFileSync(path.join(dtz,'KQvK.rtbz'),'fixture');
  expect(isolatedTablebaseDir(lib)).toBe([fs.realpathSync(external),fs.realpathSync(dtz)].join(path.delimiter));
  fs.symlinkSync(path.join(external,'KQvK.rtbw'),path.join(external,'KRvK.rtbw'));
  expect(()=>isolatedTablebaseDir(lib)).toThrow('Unsafe tablebase file');
 } finally {
  if(managedSave===undefined)delete process.env.RURU_MCP_MANAGED_SAVE;else process.env.RURU_MCP_MANAGED_SAVE=managedSave;
  if(tablebaseDir===undefined)delete process.env.RURU_MCP_TABLEBASE_DIR;else process.env.RURU_MCP_TABLEBASE_DIR=tablebaseDir;
  stub.mockRestore();fs.rmSync(temp,{recursive:true,force:true});
 }
});
