import Foundation

/// What a refused press carried, as a message reads it: the picks the person made, the parts they noted and the words
/// they wrote. The Mac's `refusedPress.ts` and Android write the same (`Fixtures/RefusedPress.json`).
public enum PhoneRefusedPress {
    public static func message(answers: [PhoneJSON], questions: [PhoneJSON], notes: [PhoneJSON], words: String) -> String {
        let picks = answers.compactMap { answer -> String? in
            guard answer["changed"].flag, let name = answer["name"].text, name != "anything_else" else { return nil }
            let labels = answer["labels"].list
            let picked = answer["values"].list.enumerated().map { at, value in
                (at < labels.count ? labels[at].text : nil).flatMap { $0.isEmpty ? nil : $0 } ?? value.text
            }
            let lines = (picked + [answer["written"].text]).compactMap { $0 }.filter { !$0.isEmpty }
            // An answer that holds nothing, such as the mark that a text is open, is no pick.
            guard !lines.isEmpty else { return nil }
            return under(questions.first { $0["name"].text == name }?["prompt"].text ?? name, lines)
        }
        let noted = notes.map { note in
            under("\"\(note["excerpt"].text ?? "")\"", [note["comment"].text ?? ""].filter { !$0.isEmpty })
        }
        return (picks + noted + [words.trimmingCharacters(in: .whitespacesAndNewlines)])
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    private static func under(_ head: String, _ lines: [String]) -> String {
        ([head] + lines.map { "- \($0)" }).joined(separator: "\n")
    }
}
