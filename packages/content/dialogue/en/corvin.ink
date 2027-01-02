=== greet ===
{ flag("cure_brewed"):
    The old man sits up in bed, colour in his face, and laughs. "Look at me. A hundred and nine and hungry as a boy. I owe you more than I can say — and so does every shard in the sky."
- else:
    An old man lies in the bed, thin as paper, faint violet light crawling under his skin. His eyes open. "Visitors. You've come about my [[sefa]]. Be gentle with her."
}
-> END

=== topic_name ===
"Corvin Vey. Wizard, once."
-> END

=== topic_job ===
"I set crystals. That was my work, for one year, a long time ago. Since then I have mostly been dying of it."
-> END

=== topic_sefa ===
{ flag("sefa_choice") == "finish":
    "She won't stop now. And I can't make myself ask her again." He closes his eyes. "Go home, if you still have one."
    -> END
}
{ flag("cure_brewed"):
    "She's putting it back. All of it. Stone by stone. I've never been prouder."
- else:
    "She thinks I don't know what she does at night. I know. I asked her to stop. A father should not cost the world."
}
-> END

=== topic_wasting ===
"The thread pulls. I feel every crystal, far away, like a held breath. When she brings their light to me I feel them weaken."
-> END

=== topic_bye ===
"Go well."
-> END
