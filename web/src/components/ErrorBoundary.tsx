import { Component, type ReactNode } from 'react'
import { t } from '../i18n'
import { href } from '../router'

/**
 * Keeps one broken page from blanking the whole app: the menu and player stay, and the page
 * area offers a way out. It clears itself when the person goes to another page.
 */
export class ErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { error: Error | null; resetKey: string }> {
  state = { error: null as Error | null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  static getDerivedStateFromProps(props: { resetKey: string }, state: { error: Error | null; resetKey: string }) {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey }
  }

  componentDidCatch(error: Error) {
    console.error(error)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert">
        <h1>{t('page.brokenTitle')}</h1>
        <p>{t('page.broken')}</p>
        <p className="muted small">{this.state.error.message}</p>
        <p className="row">
          <button className="primary" onClick={() => window.location.reload()}>
            {t('page.reload')}
          </button>
          <a href={href.home()}>{t('page.goHome')}</a>
        </p>
      </div>
    )
  }
}
