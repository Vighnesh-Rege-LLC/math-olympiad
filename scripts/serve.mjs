// Local preview. Buying is off (no secrets), so everything is open.
import { startApp } from './app-server.mjs';
const { url } = await startApp({}, Number(process.env.PORT || 4173));
console.log(url);
