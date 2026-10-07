import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Self-signed, localhost-only certificate; never installed into the OS trust store. */
export async function browserFixture() {
  let submissions = 0;
  const server = createServer(
    {
      key: readFileSync(fileURLToPath(new URL('./fixtures/localhost-key.pem', import.meta.url))),
      cert: readFileSync(fileURLToPath(new URL('./fixtures/localhost-cert.pem', import.meta.url))),
    },
    (req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (req.url === '/submit') {
        submissions++;
        res.end('unexpected submission');
        return;
      }
      if (req.url === '/slow') return;
      if (req.url === '/allowed-redirect') {
        res.writeHead(302, { location: '/' });
        res.end();
        return;
      }
      if (req.url === '/two-hop') {
        res.writeHead(302, { location: '/redirect' });
        res.end();
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'https://127.0.0.1:1/forbidden' });
        res.end();
        return;
      }
      if (req.url === '/frame') {
        res.end('<label>Frame answer<input name="frameAnswer"></label>');
        return;
      }
      if (req.url === '/empty') {
        res.end('<h1>Unknown page</h1>');
        return;
      }
      if (req.url === '/login') {
        res.end('<label>Password<input type="password"></label>');
        return;
      }
      if (req.url === '/captcha') {
        res.end('<div data-sitekey="test">Captcha</div><input>');
        return;
      }
      if (req.url === '/greenhouse-controls') {
        res.end(`<form><label>Country<select>${Array.from({ length: 244 }, (_, i) => `<option>Country ${i}</option>`).join('')}</select></label>
          <label>Year<input type="number" min="2000" max="2030" step="1" required></label></form>`);
        return;
      }
      if (req.url === '/greenhouse-upload') {
        res.end(`<div class="file-upload" role="group" aria-labelledby="upload-label-resume" aria-required="true">
          <div id="upload-label-resume">Resume*</div><div class="file-upload__wrapper"></div></div>
          <script>const wrapper=document.querySelector('.file-upload__wrapper');
          function attach(){wrapper.replaceChildren();const input=document.createElement('input');
            input.id='resume';input.type='file';input.accept='.txt';wrapper.append(input);
            input.onchange=()=>{const file=input.files[0];if(!file)return;
              const card=document.createElement('div');card.className='file-upload__filename';
              const name=document.createElement('p');name.textContent=file.name;card.append(name);
              const remove=document.createElement('button');remove.textContent='Remove file';remove.onclick=attach;card.append(remove);
              wrapper.replaceChildren(document.createTextNode('Uploading...'));
              setTimeout(()=>wrapper.replaceChildren(card),600);};}attach();</script>`);
        return;
      }
      if (req.url === '/async-greenhouse' || req.url === '/retry-greenhouse') {
        res.end(`<label>School<div class="control"><span class="singleValue"></span><input role="combobox" aria-required="true"></div></label>
          <script>const input=document.querySelector('input');let timer,opens=0;
          input.onclick=()=>{if(location.pathname==='/retry-greenhouse'&&++opens===1)return;
            clearTimeout(timer);timer=setTimeout(()=>{
            const list=document.createElement('div');list.id='schools';list.setAttribute('role','listbox');
            list.innerHTML='<div role="option">Test school</div>';document.body.append(list);input.setAttribute('aria-controls','schools');
            list.onclick=()=>{document.querySelector('.singleValue').textContent='Test school';list.remove();input.removeAttribute('aria-controls');};
          },250);};
          input.onkeydown=e=>{if(e.key==='Escape'){document.getElementById('schools')?.remove();input.removeAttribute('aria-controls');}};
          </script>`);
        return;
      }
      if (req.url === '/country-display') {
        res.end(`<label for="country-code">Country</label><div class="control"><span class="singleValue">+1</span><input id="country-code" role="combobox"></div>
          <script>const input=document.querySelector('input');let chosen='United States +1';
          input.onclick=()=>{const list=document.createElement('div');list.id='countries';list.setAttribute('role','listbox');
            for(const text of ['United States +1','Canada +1']){const option=document.createElement('div');option.setAttribute('role','option');option.setAttribute('aria-selected',String(text===chosen));option.textContent=text;
              option.onclick=()=>{chosen=text;list.remove();input.removeAttribute('aria-controls');};list.append(option);}
            document.body.append(list);input.setAttribute('aria-controls','countries');};
          input.onkeydown=e=>{if(e.key==='Escape'){document.getElementById('countries')?.remove();input.removeAttribute('aria-controls');}};
          </script>`);
        return;
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><html><body><form action="/submit" method="post">
      <label>Name<input name="name" maxlength="100"></label>
      <label>Duplicate<input name="duplicate1"></label><label>Duplicate<input name="duplicate2"></label>
      <label>Website<input name="website" type="url"></label>
      <label>Story<textarea name="story"></textarea></label>
      <label>Country<select name="country"><option>China</option><option>Singapore</option></select></label>
      <fieldset><legend>Mode</legend><label><input type="radio" name="mode" value="onsite">Onsite</label>
        <label><input type="radio" name="mode" value="remote">Remote</label></fieldset>
      <label>Agreement<input name="agreement" type="checkbox"></label>
      <label>Multiple<select name="multiple" multiple><option>A</option><option>B</option></select></label>
      <div role="combobox" aria-label="Custom">Unimplemented</div>
      <label>Resume<input name="resume" type="file" accept="text/plain,.pdf" data-max-bytes="1024"></label>
      <label>Read only<input name="readonly" readonly value="fixed"></label>
      <input type="hidden" name="token" value="do-not-read"><button type="submit">Submit</button>
      </form><iframe src="/frame"></iframe><div id="animation"></div>
      <script>setInterval(() => {document.getElementById('animation').textContent = String(Date.now())}, 50)</script>
      </body></html>`);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `https://localhost:${port}`,
    submissions: () => submissions,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
