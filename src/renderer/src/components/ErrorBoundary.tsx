import { CircleAlert } from 'lucide-react'
import { Component, type ReactNode } from 'react'
import { Button, Empty } from './ui'

/** Keeps a failure in one pane from taking the whole window down. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <Empty icon={CircleAlert} title="This view ran into a problem" action={<Button onClick={() => this.setState({ error: null })}>Try again</Button>}>
        {error.message}
      </Empty>
    )
  }
}
