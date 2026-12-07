# Differentiable Vocal Tract Dynamics

Project page for the paper *Differentiable Vocal Tract Dynamics Elicit Capable Speech Representations* (anonymous submission, under review).

- `index.html`: the project page (audio samples, method, results, codec comparison).
- `demo/`: the interactive demo. A robot head speaks test sentences and sung clips from our gestural plan; an X-ray view shows the predicted tongue, lips and jaw, and loads on the articulators let you hear the model speak under them. The demo clips come from an earlier version of the model than the numbers in the paper.

The site is static. To view it locally, run `python -m http.server` in this folder and open http://localhost:8000.

Speech from LibriTTS-R and singing from VocalSet (both CC BY 4.0). The demo's body model is fitted to MNGU0.
