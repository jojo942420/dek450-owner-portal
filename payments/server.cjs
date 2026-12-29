async function start() {
  const { startServer } = await import('./service.mjs');
  await startServer();
}

start().catch(error => {
  const messages = ['Missing test-only credentials.', 'Each merchant needs separate credentials.', 'Missing database configuration.'];
  const reason = messages.includes(error?.message) ? error.message
    : /^(?:ER_|ERR_|E[A-Z])[A-Z0-9_]{2,45}$/.test(error?.code || '') ? error.code : 'Unclassified startup error';
  console.error('Payment test service failed to start:', reason);
  process.exitCode = 1;
});
