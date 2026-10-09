import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CacheManager } from '../utils/cacheUtils';
import './Navigation.css';

interface NavItem {
  label: string;
  to: string;
  /** Prefix used to mark the link active — distinct from `to` because
      some links point to sub-paths we want highlighted for the whole family. */
  match?: string;
  icon?: string;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Home',           to: '/',         icon: '🏠' },
  { label: 'Teams',          to: '/teams',    match: '/team',    icon: '🏒' },
  { label: 'Players',        to: '/search',   match: '/player',  icon: '👤' },
  { label: 'Leaders',        to: '/trends',   match: '/trends',  icon: '📊' },
  { label: 'Advanced & WAR', to: '/advanced', match: '/advanced', icon: '⚡' },
  { label: 'Cap Tracker',    to: '/cap',      match: '/cap',     icon: '💰' },
  { label: 'Compare',        to: '/compare',  match: '/compare', icon: '⚖️' },
  { label: 'Glossary',       to: '/glossary', match: '/glossary', icon: '📖' },
];

// Quick navigation tabs for the mobile bottom bar
const MOBILE_BOTTOM_ITEMS: NavItem[] = [
  { label: 'Home',    to: '/',       icon: '🏠' },
  { label: 'Teams',   to: '/teams',  match: '/team',   icon: '🏒' },
  { label: 'Players', to: '/search', match: '/player', icon: '👤' },
  { label: 'Leaders', to: '/trends', match: '/trends', icon: '📊' },
];

function Navigation() {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  const isActive = (item: NavItem) => {
    if (item.to === '/') {
      return location.pathname === '/' ? 'active' : '';
    }
    const prefix = item.match ?? item.to;
    return location.pathname.startsWith(prefix) ? 'active' : '';
  };

  const handleClearCache = () => {
    CacheManager.clear();
    window.location.reload();
  };

  return (
    <>
      <nav className="navigation" aria-label="Main">
        <div className="nav-container">
          <Link to="/" className="nav-logo">
            <span className="logo-icon">🏒</span>
            <span className="logo-text">NHL Analytics</span>
          </Link>

          <div className="nav-desktop-wrap">
            <ul id="primary-nav-list" className="nav-links">
              {NAV_ITEMS.map((item) => (
                <li key={item.to}>
                  <Link to={item.to} className={`nav-link ${isActive(item)}`}>
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>

            <button
              type="button"
              onClick={handleClearCache}
              className="nav-refresh-btn"
              aria-label="Clear cache and refresh data"
              title="Clear cache and reload fresh stats"
            >
              <span className="refresh-icon" aria-hidden="true">↻</span>
              <span className="refresh-text">Refresh</span>
            </button>
          </div>

          <div className="nav-mobile-actions">
            <button
              type="button"
              onClick={handleClearCache}
              className="nav-mobile-refresh-btn"
              aria-label="Refresh data"
              title="Clear cache and reload"
            >
              ↻
            </button>
            <button
              className="nav-hamburger"
              onClick={() => setMenuOpen(!menuOpen)}
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              aria-controls="mobile-drawer-nav"
            >
              <span className={`hamburger-line ${menuOpen ? 'open' : ''}`} />
              <span className={`hamburger-line ${menuOpen ? 'open' : ''}`} />
              <span className={`hamburger-line ${menuOpen ? 'open' : ''}`} />
            </button>
          </div>
        </div>

        {/* Mobile slide-out drawer menu */}
        <div
          id="mobile-drawer-nav"
          className={`nav-mobile-drawer ${menuOpen ? 'drawer-open' : ''}`}
        >
          <div className="drawer-header">
            <span className="drawer-title">Navigation</span>
            <button
              className="drawer-close-btn"
              onClick={() => setMenuOpen(false)}
              aria-label="Close menu"
            >
              ✕
            </button>
          </div>
          <ul className="drawer-links">
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  className={`drawer-link ${isActive(item)}`}
                  onClick={() => setMenuOpen(false)}
                >
                  <span className="drawer-link-icon">{item.icon}</span>
                  <span className="drawer-link-label">{item.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="drawer-footer">
            <button
              type="button"
              onClick={handleClearCache}
              className="drawer-refresh-btn"
            >
              ↻ Clear Cache & Reload
            </button>
          </div>
        </div>
      </nav>

      {/* Mobile Sticky Bottom Bar for quick 1-thumb access */}
      <nav className="mobile-bottom-bar" aria-label="Mobile quick navigation">
        {MOBILE_BOTTOM_ITEMS.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            className={`bottom-bar-link ${isActive(item)}`}
          >
            <span className="bottom-bar-icon">{item.icon}</span>
            <span className="bottom-bar-label">{item.label}</span>
          </Link>
        ))}
        <button
          type="button"
          className={`bottom-bar-link ${menuOpen ? 'active' : ''}`}
          onClick={() => setMenuOpen(!menuOpen)}
          aria-label="More navigation options"
        >
          <span className="bottom-bar-icon">☰</span>
          <span className="bottom-bar-label">More</span>
        </button>
      </nav>
    </>
  );
}

export default Navigation;
