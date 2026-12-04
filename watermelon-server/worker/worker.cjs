'use strict';
const {identity} = require('./identity.cjs');
if (process.argv.includes('--identity-only')) {
  console.log(JSON.stringify(identity));
} else {
  require('./server.cjs').start().catch(() => {
    console.error(JSON.stringify({event: 'watermelon_worker_start_failed'}));
    process.exitCode = 1;
  });
}
