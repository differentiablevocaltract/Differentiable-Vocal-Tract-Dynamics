# Differentiable Vocal Tract Dynamics

Project page for the paper *Differentiable Vocal Tract Dynamics Elicit Capable Speech Representations* (anonymous submission, under review).

- `index.html`: the project page (audio samples, method, results, codec comparison).
- `demo/`: the interactive demo. It plays test sentences and sung clips, draws the predicted tongue, lips and jaw in a side view of the vocal tract, shows the gestural score, and plays the model's speech under a load on the articulators. The demo clips were made with an earlier version of the model than the numbers in the paper.

The site is static. To view it locally, run `python -m http.server` in this folder and open http://localhost:8000.

Speech from LibriTTS-R and singing from VocalSet (both CC BY 4.0). The demo's body model is fitted to MNGU0.
