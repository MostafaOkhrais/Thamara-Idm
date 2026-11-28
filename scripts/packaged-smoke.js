const { _electron: electron } = require('playwright');
(async()=>{
  const env={...process.env,THAMARA_TEST:'1',THAMARA_DATA:'/tmp/pk-data',THAMARA_NOSPLASH:'1'}; delete env.NODE_OPTIONS;
  const app=await electron.launch({executablePath:'/home/user/Thamara-Idm/dist/linux-unpacked/thamara-download-manager',args:['--no-sandbox','--disable-gpu'],env});
  const w=await app.firstWindow(); w.on('pageerror',e=>console.log('ERR',e.message));
  await w.waitForSelector('#toolbar .tb'); console.log('title:',await w.title(), '| tools:', await w.locator('.tb').count());
  console.log('bridge:', JSON.stringify(await w.evaluate(()=>window.thamara.call('bridgeInfo'))).slice(0,40));
  await app.close();
})().catch(e=>{console.error(e);process.exit(1)});
