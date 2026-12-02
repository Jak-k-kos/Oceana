/* The Larder's page, as the old larder laid it out. */
export const MARKUP = `<div class="wrap" id="harborView" hidden>
  <div class="titlerow"><h1>The Harbor Register</h1></div>
  <p class="sub">Every vessel that sails these drowned waters is written here, each with a hold of her own, and every storehouse ashore beside them. Choose your place, step inside, and take stock.</p>
  <div class="card"><h2>Ships at Anchor</h2><div id="shipList"></div>
    <div class="row" style="margin-top:8px"><button class="primary" id="newShipBtn">Break the Bottle on Her Bow</button></div></div>
  <div class="card"><h2>Storehouses Ashore</h2><div id="storeList"></div>
    <div class="row" style="margin-top:8px"><button class="primary" id="newStoreBtn">Lay the First Stone</button></div></div>
  <div class="card" id="bazaarCard" hidden>
    <div class="row" style="justify-content:space-between">
      <h2>The Bazaar and Recipe Book</h2>
      <button class="sm" id="rereadBtn">Reread the Bazaar</button>
    </div>
    <p class="sub" id="bazaarInfo"></p>
    <div id="bazaarReport"></div>
    <div id="bazaarStruck"></div>
  </div>
  <div class="card" id="trashCard">
    <h2>The Keeper's Chest: Scuttled Ships and Closed Storehouses</h2>
    <p class="sub">Ships sent to the bottom and storehouses shut for good are not lost at once. They rest here, stores, bunks and all, until the Keeper raises them again or lets them go forever.</p>
    <div id="trashList"></div>
    <div class="row" style="margin-top:8px"><button class="sm" id="importOldBtn">Bring In the Old Larder</button></div>
  </div>
</div>
<div class="wrap" id="holdView" hidden>
  <div class="row" style="justify-content:space-between;margin-bottom:6px">
    <div class="row"><button class="sm" id="harborBtn">&larr; The Harbor</button></div>
    
  </div>
  <div class="kicker" id="kicker">The Ship's Larder</div>
  <div class="titlerow">
    <h1 id="shipTitle">A Ship</h1>
    <div class="row"><a class="sm" id="shipActLink" href="#" hidden>Ship Actions</a><a class="sm" id="bunksLink" href="#">The Bunks</a><button class="sm" id="dockBtn" hidden>Dock</button><button class="sm" id="papersBtn">Ship's Papers</button></div>
  </div>
  <p class="sub" id="holdSub">Wherein every barrel, crate and bale is counted, and the slow, patient hunger of the sea is reckoned each morning.</p>

  <div class="card">
    <div class="row" style="justify-content:space-between">
      <div class="row">
        <button class="primary" id="dawnBtn" title="Roll every lot's Keep Die and advance the day">Dawn Breaks</button>
        <button id="feedBtn" title="Give everyone in the bunks their share of food and water">Feed the Crew</button>
        <button id="cookBtn" title="Cook a recipe from the Recipe Book">Cook</button>
        <button id="rainBtn" title="Set out the canvases and catch the rain">Catch Rain</button>
        <button class="danger" id="dmgBtn" title="Hold flooded or ship badly damaged">The Hold Is Struck</button>
        
      </div>
      <div class="row">
        <label class="inline"><span id="dayLbl">Day of the voyage</span> <input type="number" id="dayIn" min="1"></label>
        <label class="inline" title="Optional rule: one roll per Keep Die size, shared by every lot on that die"><input type="checkbox" id="sharedIn"> Shared dice</label>
      </div>
    </div>
  </div>

  <div class="card">
    <div class="tonline" id="tonLine"></div>
    <div class="stats" id="stats"></div>
  </div>

  <div class="card">
    <h2>Stow New Cargo</h2>
    <div class="row">
      <select id="catSel"></select>
      <select id="itemSel" style="min-width:220px"></select>
      <select id="formSel"></select>
      <label class="inline">Quantity <input type="number" id="qtyIn" min="1" value="1"></label>
      <label class="inline" id="dieWrap">Keep <select id="dieSel"></select></label>
      <label class="inline" id="freshWrap" hidden>Days fresh <input type="number" id="freshIn" min="1" value="2" style="width:64px"></label>
      <label class="inline" id="outWrap" hidden>Turned out <select id="outSel"><option value="none">Not recorded</option><option value="1">Effect 1</option><option value="2">Effect 2</option><option value="3">Effect 3</option><option value="short">Short</option><option value="bust">Bust</option></select></label>
      <label class="inline" id="intoWrap" hidden><select id="intoSel"></select></label>
      <label class="inline" id="payWrap">Paid from <select id="paySel"></select></label>
      <label class="inline" id="priceWrap" hidden>Price paid (SH) <input type="number" id="priceIn" min="0" style="width:90px"></label>
      <button id="addBtn">Stow It Below</button>
    </div>
    <p class="note" id="itemNote"></p>
  </div>

  <div class="card" id="tabCard">
    <div class="tabs" id="tabs" role="tablist">
      <button type="button" data-tab="hold">Hold</button>
      <button type="button" data-tab="cold" id="tabCold">Cold Hold</button>
      <button type="button" data-tab="smug">Smuggler's Hold</button>
      <button type="button" data-tab="bunks">Bunks</button>
      <button type="button" data-tab="fire">Weapons</button>
    </div>
    <div class="pane" id="holdPane" data-tab="hold">
      <div class="tablewrap">
        <table>
          <thead><tr><th>Cargo</th><th>Stowed</th><th>Sound</th><th>Spoiled</th><th>Keep</th><th>Nature</th><th></th></tr></thead>
          <tbody id="holdBody"></tbody>
        </table>
      </div>
    </div>
    <div class="pane" id="coldCard" data-tab="cold" hidden>
      <h2 id="coldTitle">The Cold Hold</h2>
      <div class="tonline" id="coldLine"></div>
      <div class="tablewrap">
        <table>
          <thead><tr><th>Cargo</th><th>Stowed</th><th>Sound</th><th>Spoiled</th><th>Keep</th><th>Nature</th><th></th></tr></thead>
          <tbody id="coldBody"></tbody>
        </table>
      </div>
      <div id="coldMake"></div>
    </div>
    <div class="pane" id="smugCard" data-tab="smug" hidden>
      <div class="row" style="justify-content:space-between">
        <h2>The Smuggler's Hold</h2>
        <button class="sm danger" id="seizeBtn">Seize the Hidden Cargo</button>
      </div>
      <div class="tonline" id="smugLine"></div>
      <div class="tablewrap">
        <table>
          <thead><tr><th>Cargo</th><th>Stowed</th><th>Sound</th><th>Spoiled</th><th>Keep</th><th>Nature</th><th></th></tr></thead>
          <tbody id="smugBody"></tbody>
        </table>
      </div>
      <div id="seizedList"></div>
    </div>
    <div class="pane" id="bunkPane" data-tab="bunks">
      <div id="bunkList"></div>
    </div>
    <div class="pane" id="fireCard" data-tab="fire" hidden>
      <h2>Fire the Weapons</h2>
      <div id="fireList"></div>
      <div id="waterList"></div>
    </div>
  </div>

  <div class="card">
    <div class="row" style="justify-content:space-between">
      <h2>The Quartermaster's Log</h2>
      <div class="row">
        <button class="sm" id="shareBtn">Send a Message in a Bottle</button>
        <button class="sm" id="loadBtn">Receive a Bottle</button>
                <button class="sm danger" id="wipeBtn">Empty the Hold</button>
      </div>
    </div>
    <div class="log" id="log"></div>
  </div>

</div>`;
