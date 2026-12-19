import { Link, Outlet } from 'react-router-dom'
import './App.css'

function App() {
  return (
    <div>
      <nav style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.5rem', padding: '1rem', borderBottom: '1px solid #ccc' }}>
        <Link to="/">Главная</Link>
        <Link to="/test-websocket">Test WebSocket</Link>
        <Link to="/tanks">Танки</Link>
        <Link to="/battle">Битва</Link>
        <Link to="/stream">Трансляция</Link>
        <Link to="/stream/active">Активные стримы</Link>
        <Link to="/backgrounds">Фоны танков</Link>
        <Link to="/decals">Декали</Link>
        <Link to="/damage-panel">Панель повреждений</Link>
      </nav>
      <Outlet />
    </div>
  )
}

export default App
