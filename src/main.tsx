import { render } from 'preact'
import { App } from './app'
import './ui/tokens.css'
import './ui/hud.css'

const app = document.getElementById('app')
if (!app) throw new Error('Missing app root')
app.replaceChildren()
render(<App />, app)
