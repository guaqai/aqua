module.exports = {
  apps: [
    {
      name: "aqua-ai",
      cwd: "/home/buddywhitman/guaq-ai/clients/aqua",
      script: "server.js",
      interpreter: "/home/buddywhitman/.nvm/versions/node/v24.15.0/bin/node",
      env: {
        NODE_ENV: "production",
        PORT: 4050
      },
      max_memory_restart: "300M",
      restart_delay: 3000
    }
  ]
};
