import ReactMarkdown from 'react-markdown';

// react-markdown renders to React elements and never injects raw HTML, so model output cannot run scripts.
export function Markdown({ children }) {
  return (
    <div className="md">
      <ReactMarkdown
        components={{
          a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer nofollow" />,
        }}
      >
        {children || ''}
      </ReactMarkdown>
    </div>
  );
}
