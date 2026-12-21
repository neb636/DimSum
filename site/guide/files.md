# Files and the editor

DimSum has a file editor for reading what the agent changed and making small edits of your own, with search, previews and a way to send code to an agent. It isn't trying to replace your IDE: open any file there with **Reveal in Finder** or **Open in Default App**.

![A TypeScript file open in the editor, with the Files panel on the right](/screenshots/editor.png)

## The Files panel

The Files panel shows the checkout's folder tree. From it you can:

- create files and folders, and refresh the tree;
- drag a file, folder or selection onto a folder to move it. Drop it in the blank space below the tree to move it to the workspace root. **Undo Move** reverses the move.
- cut, copy, paste, rename and move items to the Trash, with undo and redo for the last 50 file operations;
- right-click an item to open it, reveal it in Finder, open it in its default app or a terminal, or copy its path or relative path.

For keyboard dragging, focus the row's drag button and press <kbd>Enter</kbd>. Use the arrow keys to choose a destination, then press <kbd>Enter</kbd> to drop or <kbd>Esc</kbd> to cancel.

The usual shortcuts work while the panel has focus. See [Keyboard shortcuts](/reference/keyboard-shortcuts).

## Search

Search file **Names** or **Contents**. Contents search supports **Match case**, **Regular expression** and limiting the search to a folder. Press <kbd>⇧</kbd><kbd>⌘</kbd><kbd>F</kbd> to search contents with **Find in Files**.

Each matching line is colored the way the editor colors that file's language. A file with no known language shows plain text. Each line is colored by itself, so a line inside a multi-line comment or string can be colored as code.

To jump to a file by name, press <kbd>⌘</kbd><kbd>P</kbd> (**Go to File…**). This also works while a terminal has focus.

## The editor

Click a file to open it in a preview tab, shown in italics. The next file you click replaces it. Double-click a file, edit it, or choose **Keep open** to keep the tab.

- An unsaved file shows a dot on its tab. Press <kbd>⌘</kbd><kbd>S</kbd> to save.
- If the file changes on disk while you have unsaved edits, DimSum asks whether to **reload** it or **keep yours**.
- The editor's menu has Find, Replace and **Send to Agent…**, which sends the selected code to a session's draft. See [Agent sessions](/guide/agent-sessions#sending-code-from-a-file).

## Previewing HTML and Markdown

HTML and Markdown files open as code. Switch the **Code / Preview** toggle in the tab's header to see them rendered; each tab remembers its choice, and **Code** brings back the editor with any unsaved edits.

![README.md shown as a Markdown preview](/screenshots/markdown-preview.png)

- **Markdown** previews follow the editor as you type. Pictures and links resolve next to the file: a link to another file in the workspace opens it in a tab, and a web link opens in your browser. Pictures hosted on the web show as links, since DimSum loads nothing from the web.
- **HTML** previews show the saved file as a page, with its stylesheets, scripts, data files and pictures loaded relative to it. The page reloads when the file changes on disk, or press **Reload**. It can load libraries, styles, fonts and pictures from the web, but it can only fetch files from its own workspace (never `.git`) and can't reach DimSum itself.

## Other ways to show a file

An [extension](/extend/) can add its own way to show files of some kind: a table for a CSV, a scene's hierarchy, a board's layers. The tab's toggle then offers it beside **Code**, and the extension can ask for such files to open that way first. **Code** always brings the text back, with any unsaved edits. See [File viewers](/extend/sdk#file-viewers).

![A CSV file shown as a table by a workspace extension](/screenshots/file-viewer.png)

## Opening files from outside

Press <kbd>⌘</kbd><kbd>O</kbd> to open any file, hidden ones such as `.gitignore` included. DimSum is also registered with macOS as an editor for text, configuration and source code files, so you can right-click one in Finder and choose **Open With**.

To make DimSum the default app for a file type:

1. Select a file of that type in Finder and press <kbd>⌘</kbd><kbd>I</kbd>.
2. Under **Open with**, choose DimSum.
3. Click **Change All…** and confirm.

macOS has no file type for names such as `.gitignore` or `Dockerfile`, so it doesn't suggest DimSum for them. Open those with <kbd>⌘</kbd><kbd>O</kbd>.

A file opened this way shows up in the sidebar's files-only entry. From its tab menu, **Open Folder as Workspace…** opens the folder that contains it as a workspace.
