'use strict';
const { execFile } = require('child_process');
function execute(action) {
  const p = process.platform;
  let cmd;
  if (action === 'shutdown') cmd = p === 'win32' ? ['shutdown', ['/s', '/t', '0']] : p === 'darwin' ? ['osascript', ['-e', 'tell application "System Events" to shut down']] : ['systemctl', ['poweroff']];
  else if (action === 'sleep') cmd = p === 'win32' ? ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']] : p === 'darwin' ? ['pmset', ['sleepnow']] : ['systemctl', ['suspend']];
  else return false;
  execFile(cmd[0], cmd[1], () => {});
  return true;
}
module.exports = { execute };
