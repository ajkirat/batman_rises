export default function Template({ children }: { children: React.ReactNode }) {
  // a template is created fresh on every navigation, so the page-turn plays each time a section is opened
  return <div className="turn-shadow"><div className="turn-page">{children}</div></div>;
}
