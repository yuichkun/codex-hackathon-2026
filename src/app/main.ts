import { createApp } from 'vue';
import App from './App.vue';
import './fonts.ts';
import './tokens.css';

// The look in use (tokens.css). `?theme=screen` or `?theme=plate` tries another on this page.
const theme = new URLSearchParams(location.search).get('theme');
if (theme) document.documentElement.dataset.theme = theme;

createApp(App).mount('#app');
