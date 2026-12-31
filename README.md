# Polkadot Governance Portal

The [Polkadot Governance Portal](https://polkadot.petrow.ski/) is a tool for creating and following
active referenda. Its focus is Polkadot, and by default the Root, Whitelisted Caller, and Wish for
Change tracks and the Fellowship's own business. The other tracks are a switch away. It also
supports Kusama, including upgrade referenda that use the Polkadot Fellowship to whitelist a
proposal.

## Features

The portal:

- Lists active referenda and lets connected accounts vote on them.
- Follows a few tracks unless asked for more. The tracks are in groups with a switch each: Core
  (Root, Whitelisted Caller, and Wish for Change), Network Admin, and Treasury for the public, and
  Fellows (the tracks of the ranks), Member Management, and Kill Switch for the Fellowship. Core,
  Fellows, and Kill Switch are on at first, and a switch above them turns every group on or off.
  A group's switch lists its tracks, as the chains have them, while the mouse rests on it or
  the keyboard is on it. A Fellowship referendum that whitelists a call shows with the
  Whitelisted Caller track, whether or not Fellows is on. The referendum that a link names shows
  whatever is switched on. So does one that an account of the wallet submitted, if it was read:
  any of the Fellowship, and a public one on the Whitelisted Caller track, on a track that is
  switched on, or in the group of a track that a referendum was built on during the visit.
- Lets an account act for a Fellowship member that has made it a proxy on Collectives. It votes,
  opens Fellowship referenda, and places their decision deposits for the member, with
  `Proxy.proxy`. Deposits come from the member's account, and fees from the account that signs.
  A preimage is noted for the member too if the kind of proxy permits it, as `NonTransfer` does,
  and by the account that signs if not. Proxies with a delay are not supported, and public
  referenda are always acted on by the connected account itself.
- Shows a Fellowship member its standing beside the referenda: when its rank can next be
  demoted, flagged from a month before, and when it can next be promoted. From there the member
  chooses to ask for retention or promotion, and puts forward as evidence the link to the pull
  request of `polkadot-fellows/Evaluations` that argues for it. A member of rank 3 or higher can
  also open the referendum that decides it. A proxy of a member can do the same for it, as far
  as its kind of proxy permits.
- Shows a Fellowship member its salary in a panel of its own. There the member joins the
  payroll, registers, and claims its salary, and sets its salary to active or passive. A proxy of
  a member can do the same for it, as far as its kind of proxy permits. The panel also shows what
  the member's account holds on Asset Hub of the assets that salaries are paid in: HOLLAR,
  dotUSD, USDT, and USDC. Only these are looked for, and only once the panel is unfolded.
- Converts the HOLLAR of a member's salary to DOT by way of Hydration, in one transaction that
  the member's account signs on Asset Hub. Hydration swaps the HOLLAR and sends the DOT to the
  same account on Asset Hub. It swaps only if that gives at least a minimum, which follows from
  the price of the moment and the slippage that the member allows. Otherwise the HOLLAR comes
  back to Asset Hub. Before anything is signed, the portal dry-runs every step on both chains,
  and shows what would arrive and what the fees are.
- Titles a Fellowship referendum that only retains or promotes a member by what it decides, such
  as "Retain Alice at Rank I", with the member by its identity on Polkadot. It does so only when
  the call is `FellowshipCore.approve`, `promote`, or `promote_fast` itself, on a track whose
  origin may make it. Any other referendum is titled by its calls. While the referendum is
  active, its card shows the evidence that the member has on record.
- Links related referenda, such as a Whitelisted Caller referendum and the Fellowship referendum
  that whitelists it.
- Offers to place the decision deposit and vote aye when opening a referendum. Both are chosen by
  default, and take a second signature once the referendum is finalized and its index is known.
- Gives every card a link, such as `#polkadot-1973`, that opens the page on that referendum.
- Links each referendum to its page on [Subsquare](https://subsquare.io), where it is discussed.
- Lets the account that submitted a referendum set the title and description that Subsquare shows
  for it, by signing a message (not a transaction). For a system upgrade to a Fellowship release,
  and the Fellowship referendum that whitelists it, the fields start from a template. On a
  Fellowship referendum, a proxy of the submitter can sign for it.
- Notes on a public referendum that its call is already on the Whitelist, in place of a
  Fellowship referendum to vote on.
- Keeps a referendum on the page for 24 hours after it ends, with how it ended and its final
  tally. A link to a referendum that ended earlier still opens it, with a note that its call is decoded
  with the current runtimes. Both need an RPC node that keeps
  old state, since a chain drops the call and tally of a referendum when it ends.
- Builds system upgrade proposals from a Fellowship release in a release wizard, using
  [`opengov`](https://github.com/joepetrowski/opengov-cli). Runtimes that are in no release, such
  as a fix that should not be public before it is enacted, can be given as local files, which are
  read in the browser and not uploaded, or as hashes. A link to share carries the hashes.
- Builds the referendum for any other call on every track of public referenda, from Root to Big
  Spender. Technical Maintenance and Prosperity Emergency are offered on Polkadot alone, since
  Kusama has no such tracks. The call is built elsewhere, such as in the PAPI console or
  Polkadot-JS Apps, and given as its encoded call data. The portal shows it decoded before
  anything is signed. On the Whitelisted Caller track, the Fellowship referendum that whitelists
  the call is built as well. A link to share carries the call.
- Creates referenda, and gives a link to share for those that a user cannot create (e.g., if they
  are not a Fellow of sufficient rank).
- Decodes proposals across all chains to show what each one does.
- Prompts to apply an authorized upgrade when one is pending, from the release or from a local
  file.
- Prompts to clear votes and locks on a connected account.
- Looks, when asked, for the deposits that the wallet's accounts can take back: the decision and
  submission deposits of finished referenda, and the deposits of preimages that they noted. Each
  account takes back what is ticked in one batch per chain. A preimage that an open referendum
  or a scheduled call needs is marked and is not ticked. What is found can be acted on for five
  minutes, and is then read again.

## Design

The portal presents a unified view of the network, exposing details like specific parachains only
when pertinent to evaluating a proposal.

The page has up to three columns. The first holds the switches of the tracks. The second is about
the network: the release wizard, the panel for proposing a call, approved upgrades, and the
referenda. The third is there once a wallet is connected, and is about its accounts: Fellowship
membership, Fellowship salary, and account cleanup. The columns beside the network stay in view
while the referenda scroll. The switches have their column from 1,280 pixels without a wallet and
from 1,536 pixels with one, and are otherwise in a panel above the referenda. A window narrower than
1,280 pixels has one column, with the accounts above the network. There, the panels of the accounts
are folded to a line each that says what needs attention, so that the referenda stay near the top.
The membership panel is unfolded while it flags a demotion, unless the visitor folds it. The salary
panel is unfolded only where the accounts have a column, and only while the member has a step to
take, such as a claim. The release wizard and the panel for proposing a call are folded at any
width, unless a link opened them. A submission that is under way is listed under "Your submissions"
while its panel is folded.

When possible, the portal presents information semantically. For example, instead of a generic
"Proposal to `System.authorize_upgrade`", the portal matches the inner code hash with a Fellowship
release and displays "System Upgrade to Version 2.6.0". When it cannot confidently express this, it
defaults to plainly stating a proposal's calls.

The portal is a static site and keeps nothing about its users outside their browsers. A visitor's
choice of tracks is stored in the browser alone. It reads only live chain state and does not index
data itself or rely on API calls to third-party indexers. It uses GitHub's API to download runtime
build artifacts. It hashes each Wasm blob and compares the hash to the release notes, but it does
not build the blob from source.

The switches decide which public tracks are read, not only which are shown. Some things are read
whatever is switched on: the Whitelisted Caller track, since the release wizard checks what is
already open on it, a track that is in no group, the referendum that a link names, and every
Fellowship referendum, which one read gives. When a referendum is built for a call on a track
that is switched off, the group of that track is read for the rest of the visit, without being
shown, so that the step can tell whether the referendum is open already. A referendum that is
opened on such a track is listed for the rest of the visit, and later only while its group is
switched on.

To find the ongoing referenda, the portal reads from the newest down, and can usually stop early.
When it cannot, it reads all of them once, and the browser then remembers the oldest one that is
still ongoing, so that a later visit stops there. That number is a fact about the chain and is
kept only in the browser.

The portal reads from public RPC endpoints. A connection that is open but has sent no block after
three seconds is given up for the chain's next endpoint, or for a new connection to its only one.
The wait doubles each time, up to 24 seconds, and the connection after that is left alone.

The conversion of a salary is the one thing for which the portal reads a chain that is not a system
chain. It connects to Hydration only when a member asks for a quote. A quote comes from dry runs: of
the transaction itself on Asset Hub, of the message that it sends on Hydration, and of the message
that Hydration sends back on Asset Hub. The same is done for a swap that fails, to show that the
HOLLAR would come back. Asset Hub takes its fee for that through a small pool of HOLLAR and DOT,
whose price is easily moved. The transaction therefore lets it take one HOLLAR at most, or a quarter
of an amount of less than four HOLLAR, and the portal gives no quote unless the fee is well below
that. If the fee came to more when the HOLLAR comes back, the HOLLAR would be trapped on Asset Hub.
The same holds for the DOT that arrives, of which Asset Hub may take one DOT at most, or a quarter
of a minimum of less than four DOT. The portal offers the transaction only if every step does what
is expected, and what is signed is the call that was dry-run. A dry run that passes is strong
evidence and not a guarantee: Prices move, and a chain can decide otherwise when the transaction
runs. The minimum that the swap must give is what protects against the first. A quote can be acted
on for two minutes. After the transaction is finalized, the portal watches the balances of the
account on Asset Hub to say whether the DOT arrived or the HOLLAR came back.

Runtimes that are in no release are checked less. A local runtime file is hashed in the browser,
and its chain and version are read from the runtime itself, but nothing tells whether it is the
build that it should be. A runtime given by its hash alone, pasted or in a shared link, is not
checked at all, and the page says so.

A call that is proposed as given is not judged. The portal checks that it is exactly one call of
the live Asset Hub runtime, and that the referendum dispatches that call on the chosen track. A
call with bytes after its end is refused: The chain would pass over them, and voters would not see
them. Whether the call does what its proposer intends, and whether it accepts the origin of the
track, is for the proposer to check.

The portal is not a discussion forum. It follows active referenda, and keeps one that has ended in
view for 24 hours, or for as long as someone holds a link to it. Discussion happens on Subsquare.
The portal calls Subsquare's API only when a submitter opens the editor for a title and
description. Nothing else on the page depends on it.

## Development

You need Node.js 22 or later. `npm install` fetches the dependencies, including the prebuilt
`opengov` WebAssembly package, and generates the chain descriptors from the metadata in `.papi/`.

Everyday commands:

- `npm run dev`: local development server.
- `npm run build`: type check and production build in `dist/` (what Netlify runs).
- `npm test`: run the tests. They decode recorded calls against the bundled metadata and need no
  network.
- `npm run lint`: lint with oxlint.
- `npm run format`: format with Prettier.

Maintenance commands:

- `npm run snapshot`: print the proposals that the page reads for the switches that are on by
  default, from live chains.
- `npx tsx scripts/fixtures.ts`: record the test fixtures again from live chains.
- `npx papi update`: refresh the bundled chain metadata in `.papi/`, then `npx papi`.

## Deployment

The portal is hosted on Netlify, which builds and publishes every push to `main`. The configuration
is in `netlify.toml`. Two parts of it are needed by the portal, so a copy hosted elsewhere must
provide them too:

- **A proxy for runtime files.** GitHub serves release assets without CORS headers, so a browser
  cannot read them directly. The edge function in `netlify/edge-functions/release-asset.js` serves
  them at `/release-asset/:tag/:file`. It fetches only runtime files of `polkadot-fellows/runtimes`
  releases, and stores nothing.
- **Security headers.** The content security policy lists every host that the portal may connect to.
  An RPC endpoint added to `src/chains.ts` must also be added there, and so must the Subsquare APIs
  in `src/gov/subsquare.ts`. Tests check both.

`npm run dev` does not apply the headers, and it replaces the edge function with a proxy of its
own. To test both as Netlify serves them, build the portal and run
`npx netlify dev --offline --dir dist`.

## Contributing

The portal is open source and contributions are welcome. Open an issue or a pull request. Automated
checks cover formatting, lint, tests, and the build on every pull request.

## License

The portal is licensed under the [Apache License, Version 2.0](LICENSE).
