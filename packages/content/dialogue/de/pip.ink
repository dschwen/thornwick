// Pip, ein Flüchtlingskind aus Aumen (deutsch). Dieselben Knoten wie dialogue/en/pip.ink.
=== greet ===
{ flag("met_pip"):
    „Du bist wieder da! Hast du was zu essen?“
- else:
    Ein kleines Mädchen in einem drei Nummern zu großen Mantel hüpft von einer umgedrehten Kiste. „Ihr seid neu. Ihr seid mit der Skua gekommen. Ich bin Pip, ich komme aus [[aumen=Aumen]], und ich weiß alles, was hier passiert. Fragt mich.“
    ~ setFlag("met_pip", true)
}
-> END

=== topic_name ===
„Pip. Das ist kurz für irgendwas, aber das verrate ich nicht.“
-> END

=== topic_job ===
„Ich passe auf. Die Großen sind alle damit beschäftigt, traurig zu sein, also muss es jemand tun.“
-> END

=== topic_aumen ===
„Unser Himmel ist wackelig geworden. Papa sagt, die Sterne waren an den falschen Stellen. Also sind wir hergekommen, und jetzt ist es stattdessen kalt.“
-> END

=== topic_stranger ===
„Die graue Dame? Sie kam einmal mit der Nachtfähre und ist mit der großen Wache zum [[vault=Gewölbe]] hinauf. Sie hatte eine Tasche, die geleuchtet hat. Er hat sie reingelassen.“ Sie stemmt die Hände in die Hüften. „Er darf niemanden reinlassen. Das weiß ich.“
~ setFlag("w_pip", true)
~ learn("ketter")
~ learn("lady")
-> END

=== topic_lady ===
-> topic_stranger

=== topic_vault ===
„Die große Tür hinter der Gilde. Die Wache heißt [[ketter=Ketter]]. Er ist griesgrämig.“
-> END

=== topic_ketter ===
„Er hat die graue Dame reingelassen. Er ist griesgrämig UND ein Lügner.“
-> END

=== topic_bye ===
„Tschüss! Bringt Essen mit!“
-> END
