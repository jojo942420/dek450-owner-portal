async function start() {
  const { startServer } = await import('./service.mjs');
  await startServer();
}

start().catch(() => {
  console.error('Payment test service failed to start. Check the runtime and configuration.');
  process.exitCode = 1;
});
