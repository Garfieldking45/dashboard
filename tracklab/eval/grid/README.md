# GRID sample clips

Eleven clips from the GRID audiovisual sentence corpus, used as a small, fixed evaluation set for the Lip Reader.

- Source corpus: M. Cooke, J. Barker, S. Cunningham, X. Shao, "An audio-visual corpus for speech perception and automatic speech recognition", J. Acoust. Soc. Am. 120(5), 2006. Distributed at https://zenodo.org/records/3625687 under **Creative Commons Attribution 4.0 International** (CC BY 4.0). The talkers were recorded for this public research corpus.
- These files: the sample `.mpg` clips shipped in https://github.com/rizkiarm/LipNet (`evaluation/samples`, MIT licensed repository), re-encoded to H.264 MP4 at 25 fps (CRF 14, no audio) so browsers can play them. No other changes.
- Transcripts come from GRID's file naming code (command, colour, preposition, letter, digit, adverb). For `swwp2s`, the corpus's word alignment file was checked against the decoded name.

GRID uses a tiny fixed grammar ("bin blue at f two now"), recorded in a studio. It is out of domain for the LRS3 model (TED talks), so these clips test the pipeline end to end and give a repeatable number, not a measure of everyday accuracy. Use clips of your own for that.
