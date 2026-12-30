import './ui/theme.css';
import { RootDeckApp } from './ui/app';

const mount = document.getElementById('app');
if (mount) {
  new RootDeckApp(mount);
}
