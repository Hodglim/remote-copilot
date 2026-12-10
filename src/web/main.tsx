import { render } from 'preact';
import { App } from './App';
import { createStore } from './store';
import './styles.css';

const proto = location.protocol === 'https:' ? 'wss' : 'ws';
const store = createStore(`${proto}://${location.host}/ws`);
render(<App store={store} />, document.getElementById('app')!);
