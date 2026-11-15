# Welcome to your Lovable project

## Project info

**URL**: https://lovable.dev/projects/e79c57c4-8f8a-49e2-b911-080e7cbeede6

## How can I edit this code?

There are several ways of editing your application.

**Use Lovable**

Simply visit the [Lovable Project](https://lovable.dev/projects/e79c57c4-8f8a-49e2-b911-080e7cbeede6) and start prompting.

Changes made via Lovable will be committed automatically to this repo.

**Use your preferred IDE**

If you want to work locally using your own IDE, you can clone this repo and push changes. Pushed changes will also be reflected in Lovable.

The only requirement is having Node.js & npm installed - [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating)

Follow these steps:

```sh
# Step 1: Clone the repository using the project's Git URL.
git clone <YOUR_GIT_URL>

# Step 2: Navigate to the project directory.
cd <YOUR_PROJECT_NAME>

# Step 3: Install the necessary dependencies.
npm i

# Step 4: Start the development server with auto-reloading and an instant preview.
npm run dev
```

**Edit a file directly in GitHub**

- Navigate to the desired file(s).
- Click the "Edit" button (pencil icon) at the top right of the file view.
- Make your changes and commit the changes.

**Use GitHub Codespaces**

- Navigate to the main page of your repository.
- Click on the "Code" button (green button) near the top right.
- Select the "Codespaces" tab.
- Click on "New codespace" to launch a new Codespace environment.
- Edit files directly within the Codespace and commit and push your changes once you're done.

## What technologies are used for this project?

This project is built with:

- Vite
- TypeScript
- React
- shadcn-ui
- Tailwind CSS

## Arabic vector-font format prototype

Open `/vector-studio` to experiment with the app's local, editable `.avf.json`
draft format. It stores SVG path data for Arabic contextual forms, advances,
and optional `joinPrev` / `joinNext` anchors. The preview selects isolated,
initial, medial, and final forms deterministically from the Arabic joining
rules. SVG imports may use any positive `viewBox`; path coordinates are scaled
proportionally and centered in the `1000 × 1000` workspace. Imports currently
support SVGs made only of paths, without path transforms.

The format is experimental and app-specific: this prototype does not export
TTF/OTF, handle arbitrary scripts, or replace a production text-shaping engine.
Use **Download AVF** to keep a portable copy of the current draft.

The Arabic contextual image workflow stores each labeled form image in this
browser's IndexedDB and restores it on return. These drafts are device-local;
they are not a shared training corpus. Building a font sends the selected
images to the configured Python font engine. The current engine builds from the
forms supplied by the user; it does not train a model or infer missing forms.

## How can I deploy this project?

Simply open [Lovable](https://lovable.dev/projects/e79c57c4-8f8a-49e2-b911-080e7cbeede6) and click on Share -> Publish.

## Can I connect a custom domain to my Lovable project?

Yes, you can!

To connect a domain, navigate to Project > Settings > Domains and click Connect Domain.

Read more here: [Setting up a custom domain](https://docs.lovable.dev/tips-tricks/custom-domain#step-by-step-guide)
