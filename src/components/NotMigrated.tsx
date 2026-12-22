export function NotMigrated() {
  return (
    <div className="center">
      <div className="card wide">
        <h1>One more step</h1>
        <p className="lede">The database is connected, but it has no tables yet. In a terminal, in the project folder, run:</p>
        <p>
          <code>npm run db:migrate</code>
        </p>
        <p className="lede">Then reload this page.</p>
      </div>
    </div>
  );
}
