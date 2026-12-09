// Quit URL for Safe Exam Browser: SEB closes itself when it loads this page
// (quitURL in the generated .seb file). In a normal browser it is just a
// confirmation page.
export default function ExamFinishedPage() {
  return (
    <main style={{ maxWidth: 560, margin: '80px auto', textAlign: 'center', fontFamily: 'system-ui' }}>
      <h1>Exam finished</h1>
      <p>Your answers were submitted. You can close this window.</p>
      <a href="/dashboard">Back to dashboard</a>
    </main>
  );
}
