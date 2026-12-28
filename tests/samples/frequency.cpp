#include <iostream>
#include <string>
using namespace std;

int main() {
    string s;
    char query;
    cin >> s >> query;
    int count[26] = {};
    for (int i = 0; i < s.size(); ++i)
        count[s[i] - 'a']++;
    int matches = 0;
    for (const char& c : s)
        if (c == query) matches += 1;
    int answer = count[query - 'a'];
    cout << answer << ' ' << matches << '\n';
}
