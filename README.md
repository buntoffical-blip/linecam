# linecam
Linecam webpage coded with Claude to view the linecams in a cool way
link to the page
https://buntoffical-blip.github.io/linecam/#grid

I recommend 80% page zoom for the full "batman camera look"

use this to check how long the line is for Qdoba idk

just open the webpage in a browser

use the scanlines button to toggle the crt scanlines. 
Use the Grid button to see all the cameras for that section, use the rotate button to see them rotate.

With WebGL available, the scanlines button turns on a full shader CRT (crt.js): the rotate view gets
a curved glass tube with chromatic aberration, true device-pixel scanlines, aperture grille, a rolling
refresh band, and animated static when a camera dies; the grid gets per-tile vignettes and staggered
roll bands from a single overlay canvas. No WebGL? It falls back to plain CSS scanlines. Still a static
site - no build step, GitHub Pages workflow untouched.

This uses the public api for the webcams, I just found it and reverse engineered it for this project. 
