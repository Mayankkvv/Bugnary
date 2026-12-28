#include <iostream>
#include <string>
using namespace std;

int main() {
    string word = "cat";
    int index = 1; // Bug: copy the final character at index 2.
    string result = "ca";
    result.push_back(word[index]);
    char answer = result.back();
    cout << answer << '\n';
}
