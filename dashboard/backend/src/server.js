import dotenv from 'dotenv';
import { config } from './config/index.js';
import { createApp } from './app.js';

dotenv.config();

const app = createApp();
app.listen(config.port, () => {
  console.log(`PARK-AI API http://localhost:${config.port}`);
});
