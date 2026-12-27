import { createRoot } from 'react-dom/client'
import App from './App'
import { Safe } from './Safe'
import './style.css'

createRoot(document.getElementById('root')!).render(<Safe what="빛길 화면을" whole><App /></Safe>)
