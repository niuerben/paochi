import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
export async function greenhouseFixture() {
  let submissions = 0;
  const server = createServer(
    {
      key: readFileSync(new URL('../browser/fixtures/localhost-key.pem', import.meta.url)),
      cert: readFileSync(new URL('../browser/fixtures/localhost-cert.pem', import.meta.url)),
    },
    (req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.url === '/submit') {
        submissions++;
        req.resume();
        res.end(
          '<main id="application_confirmation">Thank you for applying. Your application was received.</main>',
        );
        return;
      }
      if (req.url === '/frame') {
        res.end('<label>Frame answer<input name="frame"></label>');
        return;
      }
      res.end(`<!doctype html><html><body>
      <form id="application_form" action="/submit" method="POST">
      <label>Name<input name="name" aria-required="true" maxlength="100"></label>
      <label>Email<input name="email" type="email" required></label>
      <label>Website<input name="url" type="url"></label>
      <label>Duplicate<input name="duplicate1"></label><label>Duplicate<input name="duplicate2"></label>
      <label for="country">Country</label><div class="control">
        <span class="singleValue"></span><input id="country" role="combobox" aria-controls="countries" aria-required="true" aria-label="Country" autocomplete="off">
      </div><div class="select-shell"><input required tabindex="-1" aria-hidden="true" value="internal-valid"><input type="hidden" role="combobox"></div><div id="countries" role="listbox" style="display:none"><div role="option">China</div><div role="option">Singapore</div></div>
      <label>Motivation<textarea name="motivation"></textarea></label>
      <label>Resume<input name="resume" type="file" accept=".pdf,text/plain" required data-max-bytes="1000000"></label>
      <iframe src="/frame"></iframe><button type="submit">Submit Application</button></form>
      <script>
      const input=document.querySelector('#country'), list=document.querySelector('#countries');
      input.addEventListener('click',()=>list.style.display='block');
      input.addEventListener('keydown',e=>{if(e.key==='Escape')list.style.display='none'});
      list.querySelectorAll('[role=option]').forEach(o=>o.addEventListener('click',()=>{document.querySelector('.singleValue').textContent=o.textContent;list.style.display='none'}));
      </script></body></html>`);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture address unavailable');
  return {
    url: `https://localhost:${address.port}`,
    submissions: () => submissions,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
