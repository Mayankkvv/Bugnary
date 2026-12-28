#include <iostream>
#include <string>
using namespace std;

bool palindrome(const string& word, int left, int right) {
    if (left >= right) return true;
    return word[left] == word[right] && palindrome(word, left + 1, right - 1);
}

int main() {
    string s;
    cin >> s;
    bool answer = !s.empty() && palindrome(s, 0, s.length() - 1);
    cout << answer << '\n';
}
