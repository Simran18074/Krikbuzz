import 'dotenv/config';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3001);
const { server, close } = createApp({ enableSimulator: true });

server.listen(PORT, () => {
  console.log(`Krikbuzz Live server running on http://localhost:${PORT}`);
});

process.on('SIGINT', async () => {
  await close();
  process.exit(0);
});
