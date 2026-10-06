// Start explicitly so an inherited import-only flag cannot disable development startup.
process.env.PAOCHI_SERVER_IMPORT = '1';
try {
  const { startServer } = await import('../apps/server/src/bootstrap/main.js');
  await startServer();
} catch (error) {
  console.error('后端启动失败：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
