// pm2: `pm2 start ecosystem.config.js && pm2 save`
module.exports = {
  apps: [{
    name: 'sauce-status',
    script: 'index.js',
    cwd: __dirname,
    exp_backoff_restart_delay: 2000,
    max_memory_restart: '250M',
  }],
};
